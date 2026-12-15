"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { atomicJSON } = require("../durable-store.cjs");
const { createSystemService } = require("../system-service.cjs");
const Clock = require("../planning-clock.cjs");

function fakeTime() {
  let now = 1_000_000;
  const timers = new Set();
  return {
    now: () => now,
    advance(ms) { now += ms; },
    setTimeout(fn, ms) { const timer = { fn, at: now + ms, unref() {} }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
    fire() { for (const timer of [...timers]) if (timer.at <= now) { timers.delete(timer); timer.fn(); } },
  };
}
async function fixture(t, name, planningClock, time = fakeTime(), serviceOptions = {}, creationOptions = {}) {
  const dir = path.join(__dirname, `.planning-clock-${name}-${process.pid}`);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const services = [];
  const open = () => { const s = createSystemService({ logDir: dir, atomicJSON, liveReplay: false, planningClockSource: time, ...serviceOptions }); services.push(s); return s; };
  t.after(async () => { for (const s of services) await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let service = open();
  const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" },
    ...(planningClock !== undefined ? { planningClock } : {}), ...creationOptions });
  const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
  return { dir, time, made, call, get service() { return service; },
    async restart() { await service.close(); service = open(); },
    async deploy() { for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan }); },
    continueAll: view => ({ duration: 60, continue: view.own.filter(s => s.alive !== false).map(s => s.id), groups: [] }),
    async settled(side = "a") {
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const view = await call(side);
        if (!view.resolving && !view.submitted && view.saved) return view;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail("Resolution did not settle.");
    } };
}

test("a private wake survives restart without exposing the other side's pause; Fischer increment is grid-only", { timeout: 120000 }, async t => {
  const S = require("../system-model.js");
  const model = { ...S, advance(w, duration, options) {
    if (w.time === 0 || w.time === 600) {
      const side = w.time === 0 ? "b" : "a";
      const ship = w.ships.find(s => s.side === side);
      w.nextSense = 1e9;
      w.pendingReports.push({ type: "beacon", side, availableAt: w.time + 123,
        data: { observerId: ship.id, x: ship.x, y: ship.y, receivedAt: w.time + 122, anchored: false, bearing: 0, sigma: .001 } });
    }
    return S.advance(w, duration, { ...options, async onExecutionWindow(window) {
      await options?.onExecutionWindow?.(window);
      if (window.startTime === 0 || window.startTime === 180)
        S.record(w, "combat-fire", { side: "a", shipId: w.ships.find(s => s.side === "a").id, at: w.time });
    } });
  } };
  const config = { a: null, b: { initialSeconds: 1200, incrementSeconds: 45 } };
  assert.deepEqual(Clock.normalize(config), config);
  assert.equal(Clock.publicHistory(Clock.create(config)).sides.a, null);
  const f = await fixture(t, "own-grid", config, fakeTime(), { model }, { decisionCadence: "fixed-planning" });
  await f.deploy();
  const seal = (side, view, wakeRules) => f.call(side, "orders", { turn: view.turn,
    command: { ...f.continueAll(view), duration: 600, ...(wakeRules ? { wakeRules } : {}) } });
  const [a0, b0] = [await f.call("a"), await f.call("b")];
  assert.equal(a0.planningClock, undefined);
  assert.equal(b0.planningClock.remainingSeconds, 1245);
  await seal("a", a0, { toggle: [{ id: "beacon-state-changed", enabled: true }] });
  await seal("b", b0, { add: [{ id: "watch-mobile-signal", event: "beacon-state-changed", once: true }] });
  const b1 = await f.settled("b"), sleepingA = await f.call("a");
  const Play = require("../play-state.js");
  const header = o => Play.decisionTurnBrief(Play.commander(o)).history.window;
  assert.deepEqual([b1.time, b1.turn, b1.planningClock.remainingSeconds], [180, 1, 1245]);
  assert.deepEqual([sleepingA.time, sleepingA.turn, sleepingA.submitted, sleepingA.resolving, sleepingA.boundaryRevision],
    [0, 0, true, true, a0.boundaryRevision]);
  assert.equal(b1.commandLimits.midWindowWakesRemaining, 2);
  assert.equal(b1.rollout.stopReason, "mid-window-wake");
  assert.equal(b1.rollout.causes.find(c => c.reason === "beacon-state-changed").at, 123);
  assert.deepEqual(b1.rollout.consumedWakeRules, ["watch-mobile-signal"]);
  assert.ok(!b1.wakeRules.some(rule => rule.id === "watch-mobile-signal"));
  assert.equal(b1.wakeRules.find(rule => rule.id === "beacon-state-changed").enabled, false);
  assert.deepEqual([header(b1).wake, header(b1).wakeAt, header(b1).originalEventAt, header(b1).nextSyncAt,
    header(b1).incrementApplied, header(b1).nextIncrementAt], ["mid-window-wake", 180, 123, 600, 0, 600]);
  await f.restart();
  assert.deepEqual(await f.call("a"), JSON.parse(JSON.stringify(sleepingA)));
  const restored = await f.call("b");
  assert.deepEqual(restored.wakeRules, b1.wakeRules);
  assert.deepEqual(restored.rollout.consumedWakeRules, ["watch-mobile-signal"]);
  await assert.rejects(f.call("a", "preview", { turn: a0.turn, command: f.continueAll(a0) }), { code: "TURN_RESOLVING" });
  f.time.advance(10_000);
  assert.equal((await f.call("b")).planningClock.remainingSeconds, 1235);
  await seal("b", b1);
  const a1 = await f.settled("a"), b2 = await f.settled("b");
  assert.deepEqual([a1.time, a1.turn, a1.boundaryRevision, a1.turnReport.startTime, a1.turnReport.endTime,
    a1.rollout.actualDuration, a1.rollout.causes.map(c => c.reason)], [600, 1, a0.boundaryRevision + 1, 0, 600, 600, ["sync-grid"]]);
  assert.equal(a1.turnReport.counts["combat-fire"], 2, "the sleeping report accumulates across both execution spans");
  assert.deepEqual([b2.time, b2.turn, b2.planningClock.remainingSeconds], [600, 2, 1280]);
  assert.deepEqual([header(b2).wake, header(b2).actualDuration, header(b2).interrupted, header(b2).nextSyncAt,
    header(b2).incrementApplied, header(b2).nextIncrementAt], ["sync-grid", 420, false, 1200, 45, 1200]);
  assert.equal(header(a1).incrementApplied, undefined);
  assert.equal(header(a1).originalEventAt, undefined, "the sleeping side does not see the other wake's trigger");
  assert.equal(a1.rollout.consumedWakeRules, undefined);
  assert.equal(a1.wakeRules.find(rule => rule.id === "beacon-state-changed").enabled, true);
  await seal("a", a1); await seal("b", b2);
  const a2 = await f.settled("a"), sleepingB = await f.call("b");
  assert.deepEqual([a2.time, sleepingB.time, sleepingB.planningClock.state, sleepingB.planningClock.remainingSeconds],
    [780, 600, "resolving", 1280]);
  f.time.advance(100_000);
  assert.deepEqual(await f.call("b"), sleepingB, "the sleeping bank does not tick during the other side's pause");
});

test("a rounded-down sync mark resets the wake budget and grants the Fischer increment", async t => {
  const S = require("../system-model.js"), review = S.Captains.review, syncTime = 600 - 1e-11;
  const model = { ...S, advance(w, ...args) {
    w.planningSchedule.a.midWindowWakes = 3;
    w.nextSense = 1e9;
    return S.advance(w, ...args);
  } };
  S.Captains.review = async (w, ...args) => {
    const result = await review(w, ...args);
    if (w.time === 600) w.time = syncTime;
    return result;
  };
  t.after(() => { S.Captains.review = review; });
  const f = await fixture(t, "rounded-sync", { initialSeconds: 1200, incrementSeconds: 45 }, fakeTime(), { model }, {
    decisionCadence: "fixed-planning",
  });
  await f.deploy();
  for (const side of ["a", "b"]) {
    const view = await f.call(side);
    await f.call(side, "orders", { turn: view.turn, command: { ...f.continueAll(view), duration: 600 } });
  }
  const view = await f.settled();
  assert.equal(view.time, syncTime, "classification does not round the physical epoch");
  assert.equal(view.rollout.stopReason, "sync-grid");
  assert.equal(view.commandLimits.midWindowWakesRemaining, 3);
  assert.equal(view.planningClock.remainingSeconds, 1290);
});

test("a registered heuristic can take its private turn while the human side sleeps", async t => {
  const S = require("../system-model.js");
  const model = { ...S, advance(w, ...args) {
    if (w.time === 0) {
      const ship = w.ships.find(s => s.side === "b");
      w.nextSense = 1e9;
      w.planningSchedule.b.wakeRules.find(rule => rule.id === "beacon-state-changed").enabled = true;
      w.pendingReports.push({ type: "beacon", side: "b", availableAt: 123,
        data: { observerId: ship.id, x: ship.x, y: ship.y, receivedAt: 122, anchored: false, bearing: 0, sigma: .001 } });
    }
    return S.advance(w, ...args);
  } };
  const f = await fixture(t, "own-grid-heuristic", null, fakeTime(), { model }, {
    decisionCadence: "fixed-planning", controllers: { a: "external", b: "heuristic" },
  });
  await f.call("a", "deploy", { plan: (await f.call("a")).plan });
  const a = await f.call("a");
  await f.call("a", "orders", { turn: a.turn, command: { ...f.continueAll(a), duration: 600 } });
  const next = await f.settled();
  assert.deepEqual([next.time, next.turn], [600, 1]);
  const saved = JSON.parse(await fs.readFile(path.join(f.dir, "matches", f.made.matchId + ".json"), "utf8"));
  const seals = saved.history.filter(h => h.phase === "orders");
  assert.deepEqual(seals.filter(h => h.side === "a").map(h => h.turn), [0]);
  assert.deepEqual(seals.filter(h => h.side === "b").map(h => h.turn), [0, 1]);
});

test("planning clock config is validated; null and omitted mean untimed with unchanged observations", async t => {
  assert.equal(Clock.normalize(null), null);
  assert.deepEqual(Clock.normalize(Clock.PRESETS.standard), { initialSeconds: 2700, incrementSeconds: 90 });
  for (const bad of [{ initialSeconds: 30, incrementSeconds: 0 }, { initialSeconds: 600 }, { initialSeconds: 600, incrementSeconds: 5, extra: 1 }, 5])
    assert.throws(() => Clock.normalize(bad), { code: "PLANNING_CLOCK_CONFIG" });
  const f = await fixture(t, "untimed", null);
  await f.deploy();
  const view = await f.call("a");
  assert.equal(view.planningClock, undefined);
  f.time.advance(3_600_000); f.time.fire();
  const later = await f.call("a");
  assert.equal(later.submitted, false);
  assert.equal(later.planningClock, undefined);
  const saved = JSON.parse(await fs.readFile(path.join(f.dir, "matches", f.made.matchId + ".json"), "utf8"));
  assert.equal(saved.planningClock, undefined);
});

test("the bank runs only with an unsealed own decision, stops on seal, adds the increment and stays private", { timeout: 120000 }, async t => {
  const f = await fixture(t, "charge", Clock.PRESETS.standard);
  const deploying = await f.call("a");
  assert.equal(deploying.planningClock.state, "deployment-untimed");
  assert.equal(deploying.planningClock.netDeltaSeconds, 0);
  assert.equal(deploying.planningClock.lastTurnSpentSeconds, null);
  f.time.advance(600_000);
  assert.equal((await f.call("a")).planningClock.remainingSeconds, 2700, "deployment is untimed");
  await f.deploy();
  let a = await f.call("a");
  assert.equal(a.planningClock.remainingSeconds, 2790, "the first planning boundary adds the increment");
  assert.equal(a.planningClock.netDeltaSeconds, 90);
  assert.equal(a.planningClock.state, "running");
  f.time.advance(100_000);
  a = await f.call("a");
  assert.deepEqual([a.planningClock.remainingSeconds, a.planningClock.turnElapsedSeconds], [2690, 100]);
  assert.equal(a.planningClock.netDeltaSeconds, -10);
  assert.equal(a.planningClock.lastTurnSpentSeconds, null, "an open turn is not the last closed turn");
  await f.call("a", "orders", { turn: a.turn, command: f.continueAll(a) });
  f.time.advance(50_000);
  a = await f.call("a");
  assert.deepEqual([a.planningClock.state, a.planningClock.remainingSeconds], ["sealed", 2690]);
  assert.equal(a.planningClock.lastTurnSpentSeconds, 100);
  const b = await f.call("b");
  assert.deepEqual([b.planningClock.state, b.planningClock.remainingSeconds], ["running", 2640]);
  const own = JSON.stringify(b.planningClock);
  assert.doesNotMatch(own, /2690|"history"|"sides"/, "the opponent's bank and seal timing are absent");
  assert.equal(b.planningClock.lastTurnSpentSeconds, null, "only an own closed turn counts");
  assert.deepEqual(Object.keys(b.planningClock).sort(), ["deployment", "flagFalls", "flagged", "incrementSeconds", "initialSeconds",
    "lastTurnSpentSeconds", "lowBank", "lowBankSeconds", "netDeltaSeconds", "remainingSeconds", "state", "turnElapsedSeconds"]);
  await f.call("b", "orders", { turn: b.turn, command: f.continueAll(b) });
  f.time.advance(400_000);
  const next = await f.settled();
  assert.equal(next.turn, 1);
  assert.deepEqual([next.planningClock.remainingSeconds, next.planningClock.turnElapsedSeconds], [2780, 0], "resolution is not charged");
  assert.equal(next.planningClock.lastTurnSpentSeconds, 100, "the next open turn still reports the previous spend");
  const nextB = (await f.call("b")).planningClock;
  assert.equal(nextB.remainingSeconds, 2730);
  assert.equal(nextB.lastTurnSpentSeconds, 150);
});

test("restart and operator holds exclude downtime from the durable bank", { timeout: 120000 }, async t => {
  const f = await fixture(t, "restart", { initialSeconds: 600, incrementSeconds: 30 });
  await f.deploy();
  await f.call("a");
  f.time.advance(40_000);
  assert.equal((await f.call("a")).planningClock.remainingSeconds, 590);
  await f.restart();
  f.time.advance(900_000);
  let a = await f.call("a");
  assert.equal(a.planningClock.remainingSeconds, 590, "host downtime is not charged");
  f.time.advance(10_000);
  assert.equal((await f.call("a")).planningClock.remainingSeconds, 580);
  const held = await f.service.setOperatorPause(f.made.matchId, { code: "OPERATOR_HOLD" });
  f.time.advance(300_000); f.time.fire();
  a = await f.call("a");
  assert.deepEqual([a.planningClock.state, a.planningClock.remainingSeconds, a.operatorPaused], ["paused", 580, true]);
  await assert.rejects(f.call("a", "orders", { turn: a.turn, command: f.continueAll(a) }), { code: "OPERATOR_PAUSED" });
  await f.service.clearOperatorPause(f.made.matchId, { code: "OPERATOR_HOLD", turn: held.paused.turn });
  f.time.advance(5_000);
  assert.equal((await f.call("a")).planningClock.remainingSeconds, 575);
});

test("flag fall seals continue-standing-orders, never a draft, and the next boundary gets only the increment", { timeout: 120000 }, async t => {
  const f = await fixture(t, "flag", { initialSeconds: 60, incrementSeconds: 30 });
  await f.deploy();
  let a = await f.call("a"), b = await f.call("b");
  const own = a.own.find(s => s.inventory.some(m => m.type === "drive" && m.hp > 0));
  const draft = { duration: 60, groups: [{ shipIds: [own.id], flight: { mode: "coast" } }],
    continue: a.own.filter(s => s.id !== own.id).map(s => s.id) };
  await f.call("a", "validate", { phase: "orders", turn: a.turn, command: draft }).catch(() => {});
  await f.call("b", "orders", { turn: b.turn, command: f.continueAll(b) });
  f.time.advance(91_000); f.time.fire();
  const next = await f.settled();
  assert.equal(next.turn, 1);
  const saved = JSON.parse(await fs.readFile(path.join(f.dir, "matches", f.made.matchId + ".json"), "utf8"));
  const sealed = saved.history.find(h => h.phase === "orders" && h.side === "a" && h.turn === 0);
  assert.equal(sealed.command.groups.length, 0, "the draft is not sealed");
  assert.deepEqual(sealed.command.continue.sort(), a.own.filter(s => s.alive !== false).map(s => s.id).sort());
  assert.equal(saved.planningClock.history.find(h => h.side === "a" && h.turn === 0).outcome, "flag-fall");
  assert.equal(next.planningClock.remainingSeconds, 30, "only the increment remains after a flag fall");
  assert.equal(next.planningClock.flagFalls, 1);
  assert.equal(next.planningClock.flagFall.sealed, "continue-standing-orders");
  assert.equal(next.turnReport.planningClock.flagFall.turn, 0);
  assert.equal(next.phase, "planning");
  await assert.rejects(f.call("a", "orders", { turn: 0, command: draft }), { code: "PLANNING_CLOCK_EXPIRED", status: 409 });
  b = await f.call("b");
  assert.equal(b.turnReport.planningClock, undefined);
  assert.equal(b.planningClock.flagFalls, 0);
  assert.doesNotMatch(JSON.stringify(b), /flag-fall|flagFall"/);
  const full = await f.call("a", "receipt", { action: "orders", turn: 0 });
  assert.equal(full.accepted, true);
  for (const live of [true, false]) {
    const replay = require("../replay-service.cjs").createReplayService({ logDir: f.dir, isLive: () => live });
    try {
      const listed = (await replay.list(true)).matches.find(m => m.id === f.made.matchId);
      if (live) assert.equal(listed.planningClock, undefined, "a live match never lists clock histories");
      else assert.deepEqual([listed.planningClock.sides.a.flagFalls, listed.planningClock.sides.b.flagFalls,
        listed.planningClock.sides.a.boundaries[0].outcome], [1, 0, "flag-fall"]);
    } finally { replay.close(); }
  }
});

test("an exhausted bank is not auto-played for a side that has not attended the boundary since restart", { timeout: 120000 }, async t => {
  const f = await fixture(t, "unattended", { initialSeconds: 60, incrementSeconds: 0 });
  await f.deploy();
  await f.restart();
  await f.call("a");
  f.time.advance(61_000); f.time.fire();
  const a = await f.call("a");
  assert.equal(a.planningClock.flagged, true);
  f.time.fire();
  assert.equal((await f.service.request(f.made.matchId, f.made.players.a.token, "")).submitted, true);
  const saved = JSON.parse(await fs.readFile(path.join(f.dir, "matches", f.made.matchId + ".json"), "utf8"));
  assert.equal(saved.planningClock.sides.b.flagFalls, 0);
  assert.equal(saved.history.some(h => h.phase === "orders" && h.side === "b"), false, "b's exhausted bank waits for its return");
  const b = await f.call("b");
  assert.equal(b.planningClock.flagged, true, "returning to an exhausted bank flags immediately");
});
