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
async function fixture(t, name, planningClock, time = fakeTime()) {
  const dir = path.join(__dirname, `.planning-clock-${name}-${process.pid}`);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const services = [];
  const open = () => { const s = createSystemService({ logDir: dir, atomicJSON, liveReplay: false, planningClockSource: time }); services.push(s); return s; };
  t.after(async () => { for (const s of services) await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let service = open();
  const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" },
    ...(planningClock !== undefined ? { planningClock } : {}) });
  const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
  return { dir, time, made, call, get service() { return service; },
    async restart() { await service.close(); service = open(); },
    async deploy() { for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan }); },
    continueAll: view => ({ duration: 60, continue: view.own.filter(s => s.alive !== false).map(s => s.id), groups: [] }),
    async settled() {
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const view = await call("a");
        if (!view.resolving && !view.submitted) return view;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail("Resolution did not settle.");
    } };
}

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
  f.time.advance(600_000);
  assert.equal((await f.call("a")).planningClock.remainingSeconds, 2700, "deployment is untimed");
  await f.deploy();
  let a = await f.call("a");
  assert.equal(a.planningClock.remainingSeconds, 2790, "the first planning boundary adds the increment");
  assert.equal(a.planningClock.state, "running");
  f.time.advance(100_000);
  a = await f.call("a");
  assert.deepEqual([a.planningClock.remainingSeconds, a.planningClock.turnElapsedSeconds], [2690, 100]);
  await f.call("a", "orders", { turn: a.turn, command: f.continueAll(a) });
  f.time.advance(50_000);
  a = await f.call("a");
  assert.deepEqual([a.planningClock.state, a.planningClock.remainingSeconds], ["sealed", 2690]);
  const b = await f.call("b");
  assert.deepEqual([b.planningClock.state, b.planningClock.remainingSeconds], ["running", 2640]);
  const own = JSON.stringify(b.planningClock);
  assert.doesNotMatch(own, /2690|"history"|"sides"/, "the opponent's bank and seal timing are absent");
  assert.deepEqual(Object.keys(b.planningClock).sort(), ["deployment", "flagFalls", "flagged", "incrementSeconds", "initialSeconds",
    "lowBank", "lowBankSeconds", "remainingSeconds", "state", "turnElapsedSeconds"]);
  await f.call("b", "orders", { turn: b.turn, command: f.continueAll(b) });
  f.time.advance(400_000);
  const next = await f.settled();
  assert.equal(next.turn, 1);
  assert.deepEqual([next.planningClock.remainingSeconds, next.planningClock.turnElapsedSeconds], [2780, 0], "resolution is not charged");
  assert.equal((await f.call("b")).planningClock.remainingSeconds, 2730);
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
