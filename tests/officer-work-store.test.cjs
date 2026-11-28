"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), crypto = require("node:crypto"), { spawnSync } = require("node:child_process");
const { createOfficerWorkStore, configuration } = require("../officer-work-store.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const counts = (choiceRequests = 0, conversations = 0, toolCalls = 0) => ({ choiceRequests, conversations, toolCalls });
const config = () => ({ profile: { version: 1, officerResidenceMs: 1000, cancellationDrainMs: 0,
  sides: Object.fromEntries(["a", "b"].map(side => [side, { limits: counts(3, 3, 6), reservedUrgent: counts(1, 1, 1) }])) },
  perDecision: counts(1, 0, 1) });
const game = { executionWindowVersion: 1, Captains: { workBudgetVersion: 1 } };
const testClocks = new WeakMap();
function testClock(t) {
  let clock = testClocks.get(t);
  if (!clock) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    clock = { now: 0 };
    testClocks.set(t, clock);
  }
  return clock;
}
async function fixture(t, options = {}) {
  const clock = testClock(t);
  const root = path.resolve(".test-work/officer-store-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true, mode: 0o700 }); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const saved = { id: crypto.randomUUID(), buildId: "a".repeat(64), turn: 0, stateHash: "b".repeat(64) }, world = { time: 0 };
  const authorityFile = path.join(root, "authority.json"); await atomicJSON(authorityFile, saved);
  const supplied = config(), events = [];
  const store = (extra = {}) => createOfficerWorkStore({ logDir: root, config: supplied,
    onEvent: event => events.push(event), ...options, now: () => clock.now, ...extra });
  const args = () => ({ saved, world, game, async installRequirement(requirement) {
    saved.officerWorkBudgetRequirement = requirement; await atomicJSON(authorityFile, saved);
  } });
  const filename = path.join(root, "officer-work", saved.id, "checkpoint.json");
  return { root, saved, world, supplied, authorityFile, filename, args, store, events, clock };
}
const enter = (session, index = 0, offset = 0) => session.onExecutionWindow({
  turn: offset ? 1 : 0, index, startTime: offset + index * 600, endTime: offset + (index + 1) * 600,
});
async function spend(session, time, turn = 0) {
  const { budget, perDecision } = await session.workBudgetFor({ turn, time });
  const batch = await budget.admitBatch([{ receiverId: "a-1", side: "a", urgent: false, pendingSince: time, limits: perDecision }], { time });
  await batch.run(async leases => { if (leases.size) await leases.get("a-1").reserve("choiceRequests"); });
  return { budget, batch };
}
test("officer configuration has no activation or invented defaults and explicitly guards pinned old engines", () => {
  assert.equal(configuration(undefined), null);
  assert.throws(() => configuration({}), { code: "CAPTAIN_CONFIGURATION" });
  const inactive = createOfficerWorkStore({ logDir: "." });
  inactive.assertEngine({});
  assert.throws(() => inactive.assertEngine({}, { version: 1 }), { code: "CAPTAIN_CONFIGURATION" });
  assert.throws(() => createOfficerWorkStore({ logDir: ".", config: config() }).assertEngine({}),
    { code: "CAPTAIN_CONFIGURATION" });
});
test("six charged windows survive restart, final t600 review stays in the first, and no seventh/old identity is reopened", async t => {
  const f = await fixture(t), session = await f.store().open(f.args());
  for (let index = 0; index < 6; index++) {
    await enter(session, index);
    await spend(session, index * 600); await spend(session, (index + 1) * 600);
  }
  await session.close();
  const before = JSON.parse(await fs.readFile(f.filename)), restarted = await f.store().open(f.args());
  await enter(restarted);
  const { batch } = await spend(restarted, 0);
  assert.equal(batch.leases.size, 0, "retry retains already charged routine admissions");
  const after = JSON.parse(await fs.readFile(f.filename));
  assert.equal(after.windows.length, 6);
  for (let index = 0; index < 6; index++)
    assert.deepEqual(after.windows[index].snapshot.used, before.windows[index].snapshot.used);
  assert.equal(after.windows[0].snapshot.used.a.choiceRequests, 2);
  await assert.rejects(enter(restarted, 6), { code: "CAPTAIN_WORK_IDENTITY" });
  await restarted.close();
});
test("missing required ledger and copied wrong-match ledger block without initializing fresh charges", async t => {
  const a = await fixture(t), session = await a.store().open(a.args());
  await enter(session); await spend(session, 0); await session.close();
  const original = await fs.readFile(a.filename), b = await fixture(t), other = await b.store().open(b.args());
  await enter(other); await other.close(); await fs.writeFile(b.filename, original);
  await assert.rejects(b.store().open(b.args()), { code: "CAPTAIN_WORK_IDENTITY" });
  await fs.unlink(a.filename);
  await assert.rejects(a.store().open(a.args()), { code: "CAPTAIN_WORK_STORAGE" });
  await assert.rejects(fs.stat(a.filename), { code: "ENOENT" });
  assert.ok(JSON.parse(await fs.readFile(a.authorityFile)).officerWorkBudgetRequirement);
});
test("only an authoritative prepared accepted-state transition rotates quotas and carries fairness", async t => {
  const f = await fixture(t), session = await f.store().open(f.args());
  await enter(session); const first = await spend(session, 0), old = { ...f.saved };
  await session.prepareAcceptance({ turn: 1, time: 600, stateHash: "c".repeat(64) }); await session.close();
  f.saved.turn = 1; f.saved.stateHash = "c".repeat(64); f.world.time = 600;
  const next = await f.store().open(f.args()); await enter(next, 0, 600);
  const current = await next.workBudgetFor({ turn: 1, time: 600 });
  assert.equal(current.budget.snapshot().used.a.choiceRequests, 0);
  assert.deepEqual(current.budget.snapshot().lastGranted, first.budget.snapshot().lastGranted);
  await next.close();
  await assert.rejects(f.store().open({ ...f.args(), saved: old, world: { time: 0 } }), { code: "CAPTAIN_WORK_IDENTITY" });
});
test("interrupted admissions require stopped-provider attestation and conservatively retain unknown work", async t => {
  const f = await fixture(t), moduleFile = path.resolve("officer-work-store.cjs"), durable = path.resolve("durable-store.cjs");
  const child = spawnSync(process.execPath, ["-e", `
    require(${JSON.stringify(path.resolve("dev-flags.cjs"))}).setDevFlags({experiment:true});
    const fs=require("node:fs"),{createOfficerWorkStore}=require(${JSON.stringify(moduleFile)}),
      {atomicJSON}=require(${JSON.stringify(durable)});
    (async()=>{
      const saved=JSON.parse(fs.readFileSync(process.argv[1])), config=JSON.parse(process.argv[2]);
      const store=createOfficerWorkStore({logDir:process.argv[3],config});
      const session=await store.open({saved,world:{time:0},game:${JSON.stringify(game)},
        async installRequirement(value){saved.officerWorkBudgetRequirement=value;await atomicJSON(process.argv[1],saved)}});
      await session.onExecutionWindow({turn:0,index:0,startTime:0,endTime:600});
      const {budget,perDecision}=await session.workBudgetFor({turn:0,time:0});
      await budget.admitBatch([{receiverId:"a-1",side:"a",urgent:false,pendingSince:0,limits:perDecision}],{time:0});
      process.exit(0);
    })().catch(error=>{console.error(error);process.exit(1)});
  `, f.authorityFile, JSON.stringify(f.supplied), f.root], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  Object.assign(f.saved, JSON.parse(await fs.readFile(f.authorityFile)));
  await assert.rejects(f.store().open(f.args()), { code: "CAPTAIN_WORK_RECOVERY" });
  const recovered = await f.store({ recoverInterrupted: async context => {
    assert.equal(context.owner.pid, child.pid); return { previousOwnerStopped: true };
  } }).open(f.args());
  await enter(recovered);
  const { budget } = await recovered.workBudgetFor({ turn: 0, time: 0 });
  assert.equal(budget.snapshot().used.a.choiceRequests, 1); assert.equal(budget.snapshot().used.a.toolCalls, 1);
  assert.equal(budget.snapshot().active, null);
  assert.equal(budget.snapshot().unmeasuredResidenceReservationMs, f.supplied.profile.officerResidenceMs);
  await recovered.close();
});
test("failed durable admission never dispatches and never resets the required ledger", async t => {
  const f = await fixture(t, { writeJSON: async (filename, value, options) => {
    if (value.latestEvent?.type === "work-admission") throw new Error("injected disk failure");
    return atomicJSON(filename, value, options);
  } }), session = await f.store().open(f.args());
  await enter(session);
  const { budget, perDecision } = await session.workBudgetFor({ turn: 0, time: 0 });
  const batch = await budget.admitBatch([{ receiverId: "a-1", side: "a", urgent: false, pendingSince: 0, limits: perDecision }], { time: 0 });
  let dispatched = false;
  await assert.rejects(batch.run(async leases => { await leases.get("a-1").reserve("choiceRequests"); dispatched = true; }),
    { code: "CAPTAIN_WORK_STORAGE" });
  assert.equal(dispatched, false);
  await assert.rejects(session.close(), { code: "CAPTAIN_WORK_STORAGE" });
  await assert.rejects(f.store().open(f.args()), { code: "CAPTAIN_WORK_RECOVERY" });
});
test("ownership remains held through cancelled provider work and its late durable drain", async t => {
  const f = await fixture(t), controller = new AbortController();
  const session = await f.store().open(f.args()); await enter(session);
  const { budget, perDecision } = await session.workBudgetFor({ turn: 0, time: 0 });
  const batch = await budget.admitBatch([{ receiverId: "a-1", side: "a", urgent: false, pendingSince: 0, limits: perDecision }], { time: 0 });
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; }), beginning = new Promise(resolve => { started = resolve; });
  const running = assert.rejects(batch.run(async () => { started(); await waiting; }, { signal: controller.signal }),
    { code: "CAPTAIN_WORK_CANCELLED" });
  await beginning; controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(0);
  await running;
  let closed = false;
  const closing = session.close().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  await assert.rejects(f.store().open(f.args()), { code: "CAPTAIN_WORK_OWNERSHIP" });
  release(); await closing;
  const disk = JSON.parse(await fs.readFile(f.filename));
  assert.equal(disk.latestEvent.type, "batch-drained"); assert.equal(disk.windows[0].snapshot.active, null);
  const reopened = await f.store().open(f.args()); await enter(reopened);
  assert.deepEqual((await reopened.workBudgetFor({ turn: 0, time: 0 })).budget.snapshot().used, disk.windows[0].snapshot.used);
  await reopened.close();
});
test("malformed or corrupt required checkpoints explicitly block rather than initializing fresh charges", async t => {
  const f = await fixture(t), session = await f.store().open(f.args()); await enter(session); await session.close();
  const data = JSON.parse(await fs.readFile(f.filename)); data.windows[0].snapshot = null;
  await atomicJSON(f.filename, data);
  await assert.rejects(f.store().open(f.args()), { code: "CAPTAIN_WORK_IDENTITY" });
  await fs.writeFile(f.filename, "{");
  await assert.rejects(f.store().open(f.args()), { code: "CAPTAIN_WORK_STORAGE" });
  assert.equal(await fs.readFile(f.filename, "utf8"), "{");
});
test("same-profile changed perDecision cannot reopen or weaken a required execution policy", async t => {
  const f = await fixture(t), session = await f.store().open(f.args()); await enter(session); await spend(session, 0); await session.close();
  const original = await fs.readFile(f.filename), marker = { ...f.saved.officerWorkBudgetRequirement };
  const changed = { ...f.supplied, perDecision: counts(2, 0, 2) };
  assert.equal(configuration(changed).profileHash, configuration(f.supplied).profileHash);
  assert.notEqual(configuration(changed).configurationHash, configuration(f.supplied).configurationHash);
  await assert.rejects(f.store({ config: changed }).open(f.args()), { code: "CAPTAIN_WORK_IDENTITY" });
  assert.deepEqual(await fs.readFile(f.filename), original); assert.deepEqual(f.saved.officerWorkBudgetRequirement, marker);
  const reordered = { ...f.supplied, perDecision: { toolCalls: 1, conversations: 0, choiceRequests: 1 } };
  const resumed = await f.store({ config: reordered }).open(f.args()); await enter(resumed);
  assert.equal((await resumed.workBudgetFor({ turn: 0, time: 0 })).budget.snapshot().used.a.choiceRequests, 1);
  await resumed.close();
});
