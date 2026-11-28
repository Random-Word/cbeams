"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { fixture } = require("./runtime-service-fixture.cjs");
const Observation = require("../system-observation.cjs"), Play = require("../play-state.js");
test("pinned engines without captain routing retain their original private observations", async t => {
  const f = await fixture(t);
  assert.equal(f.game.Captains.routingStatus, undefined);
  const own = await f.call(f.instance, "a");
  assert.deepEqual(own.own, [{ id: "a-1", side: "a", x: 0 }]);
  assert.equal(Object.hasOwn(own.own[0], "officerRouting"), false);
  await f.turn(f.instance);
  assert.equal((await f.call(f.instance, "b")).time, 600);
});
test("routine evidence removes duplicate contact payloads, retains receiver scope and complete association identities", () => {
  const lineage = Array.from({ length: 40 }, (_, i) => ({ observerId: "a-1", trackId: "origin-" + i, at: i }));
  const contacts = [
    { id: "c", kind: "track", ownerId: "a-1", epoch: 1, x: 0, y: 0, lineage,
      evidenceIds: ["support"], aliases: ["old-id"] },
    { id: "d", kind: "track", ownerId: "a-2", epoch: 1, x: 0, y: 0,
      origin: { observerId: "a-1", trackId: "origin-0" } },
  ];
  const full = { time: 1, contacts, own: ["a-1", "a-2"].map((id, i) => ({ id, alive: true,
    receivedIntel: { contacts: { [contacts[i].id]: contacts[i] }, friendly: { [id]: { id } },
      survey: { delivered: [{ at: 1 }] }, bearings: [{ receiver: id, at: 1 }],
      retiredContacts: { retired: { id: "retired", lineage } } } })) };
  const routine = Observation.compact(full), view = Play.commander(routine);
  assert.equal(routine.contacts.length, full.contacts.length);
  assert.equal(routine.contacts[0].lineage.length, 8);
  assert.equal(routine.contacts[0].lineageOmitted, 32);
  assert.deepEqual(routine.contacts[0].aliases, full.contacts[0].aliases);
  assert.deepEqual(routine.contacts[0].evidenceIds, full.contacts[0].evidenceIds);
  assert.equal(routine.contacts[0].lineageOriginRefs.length, 40);
  assert.equal(routine.contactOrigins.length, 40);
  assert.equal(view.contacts[0].lineageOrigins.length, 40);
  assert.deepEqual(Play.fleetContacts(view).map(g => g.members.map(m => m.id)),
    Play.fleetContacts(Play.commander(full)).map(g => g.members.map(m => m.id)));
  for (const [i, ship] of routine.own.entries()) {
    assert.equal(ship.receivedIntel.contacts, undefined);
    assert.equal(ship.receivedIntel.contactsOmitted, 1);
    assert.equal(ship.receivedIntel.contactsSource.ownerId, ship.id);
    assert.deepEqual(Object.keys(view.own[i].receivedIntel.contacts), [contacts[i].id]);
    assert.equal(ship.receivedIntel.survey, undefined);
    assert.deepEqual(view.own[i].receivedIntel.survey, full.own[i].receivedIntel.survey);
    assert.deepEqual(ship.receivedIntel.bearings, full.own[i].receivedIntel.bearings,
      "different receiver evidence must not share a store");
    assert.equal(ship.receivedIntel.retiredContacts.retired.lineageOmitted, 32);
  }
  assert.deepEqual(full.contacts[0].lineage, lineage, "publication never mutates retained evidence");
  assert.equal(full.own[0].receivedIntel.contacts.c.lineage.length, 40);
  assert.equal(routine.fullEvidence.endpoint, "inspect");
  assert.equal(routine.receiverIntel.length, 1);
  assert.deepEqual(routine.receiverIntel[0].receivers, ["a-1", "a-2"]);
});
test("shared old lineage preserves association without bridging incompatible current estimates", () => {
  const contacts = [0, 50, 10000].map((x, i) => ({ id: "c" + i, ownerId: "a-" + i,
    kind: "ranged", layer: 0, x, y: 0, vx: 0, vy: 0, epoch: 1, positionSigma: 10, velocitySigma: 1,
    lineage: [{ observerId: "old", trackId: "shared" },
      ...Array.from({ length: 8 }, (_, j) => ({ observerId: "a-" + i, trackId: `tail-${j}` }))] }));
  const full = { time: 1, own: [], contacts };
  const groups = observation => Play.fleetContacts(Play.commander(observation))
    .map(c => c.members.map(m => m.id).sort()).sort();
  assert.deepEqual(groups(full), [["c0", "c1"], ["c2"]]);
  assert.deepEqual(groups(Observation.compact(full)), groups(full));
});
test("accepted projections are cached, but sealing, resolving, rollback and new boundaries are not stale", async t => {
  const f = await fixture(t);
  const original = f.game.observe;
  let calls = 0;
  f.game.observe = (...args) => { calls++; return original(...args); };
  const initial = await f.call(f.instance, "a");
  assert.deepEqual(await f.call(f.instance, "a"), initial);
  const text = Observation.serialize(initial);
  assert.strictEqual(Observation.serialize(await f.call(f.instance, "a")), text);
  assert.equal(calls, 0, "creation already captured both accepted projections");
  initial.own[0].x = 999;
  assert.equal((await f.call(f.instance, "a")).own[0].x, 0, "library callers cannot mutate the accepted projection cache");
  const command = { duration: 600, groups: [], delta: 2 };
  const sealed = await f.call(f.instance, "a", "orders", { turn: 0, command });
  assert.equal(sealed.submitted, true);
  assert.deepEqual(sealed.ownPending, command);
  const opponent = await f.call(f.instance, "b");
  assert.equal(opponent.readiness.a, true);
  assert.equal(opponent.submitted, false);
  assert.equal(opponent.ownPending, null);
  assert.equal(calls, 0, "readiness changes do not reconstruct physical projections");
  let release;
  const advance = f.game.advance;
  f.game.advance = async function (...args) {
    await new Promise(resolve => { release = resolve; });
    return advance.apply(this, args);
  };
  const resolving = await f.call(f.instance, "b", "orders", { turn: 0, command });
  assert.equal(resolving.resolving, true);
  assert.equal(resolving.time, 0);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.call(f.instance, "a")).own[0].x, 0, "only the accepted boundary is visible");
  release();
  const accepted = await f.settled(f.instance);
  assert.equal(accepted.time, 600);
  assert.equal(accepted.own[0].x, 2);
  assert.equal(accepted.submitted, false);
  assert.equal(accepted.ownPending, null);
  assert.equal(accepted.resolving, false);
  assert.notEqual(Observation.serialize(accepted), text);
  f.game.advance = advance;
  f.game.fail = true;
  await f.turn(f.instance);
  const failed = await f.call(f.instance, "a");
  assert.equal(failed.time, accepted.time);
  assert.equal(failed.transitionFailure.code, "TRANSITION_FAILED");
  assert.equal((await f.call(f.instance, "b")).submitted, true,
    "failed execution retains the durable sealed commands for operator retry");
  assert.deepEqual(await f.call(f.instance, "a"), failed);
});
test("serialized HTTP publications encode once per response identity", () => {
  const value = Observation.cache({ own: [], readiness: { a: false, b: false } });
  const stringify = JSON.stringify;
  let encodes = 0;
  JSON.stringify = (object, ...args) => { if (object === value) encodes++; return stringify(object, ...args); };
  try {
    assert.equal(Observation.serialize(value), Observation.serialize(value));
    assert.equal(encodes, 1);
    const sealed = Observation.cache({ ...value, readiness: { a: true, b: false } });
    assert.notEqual(Observation.serialize(sealed), Observation.serialize(value));
    assert.equal(JSON.parse(Observation.serialize(sealed)).readiness.a, true);
  } finally { JSON.stringify = stringify; }
});
test("named full inspection retrieves every omitted lineage and raw receiver contact with private authentication", async t => {
  const f = await fixture(t, { engineSource: `
const clone = value => JSON.parse(JSON.stringify(value));
module.exports = { RULES:{}, clone, Captains:{algorithms:{}},
  create(){return {phase:"planning",mode:"strategic",turn:0,time:0,ships:[]};},
  observe(w,side){
    const c = {id:side+"-track",ownerId:side+"-1",kind:"track",epoch:0,
      lineage:Array.from({length:30},(_,i)=>({observerId:side+"-1",trackId:"origin",at:i}))};
    return {side,phase:w.phase,turn:w.turn,time:w.time,contacts:[c],
      own:[{id:side+"-1",receivedIntel:{contacts:{[c.id]:c}}}]};
  }
};` });
  const routine = await f.call(f.instance, "a");
  assert.equal(routine.contacts[0].lineageOmitted, 22);
  const inspected = await f.call(f.instance, "a", "inspect",
    { kind: "contact", id: "a-track", facet: "full", snapshotId: Play.snapshot(Play.commander(routine)) });
  assert.equal(inspected.data[0].lineage.length, 30);
  assert.equal(JSON.stringify(inspected).includes("b-track"), false);
  const evidence = await f.call(f.instance, "a", "inspect", { kind: "evidence", facet: "full" });
  assert.equal(evidence.data.own[0].receivedIntel.contacts["a-track"].lineage.length, 30);
  await assert.rejects(f.instance.request(f.made.matchId, "wrong", "inspect", { kind: "evidence", facet: "full" }),
    { status: 403 });
});
test("HTTP returns Retry-After while a cold match loads without blocking unrelated requests", async t => {
  const unregister = require("../boundary-state.cjs").register("http-loading", {
    version: 1, exportState: () => null,
    importState: async () => { await new Promise(resolve => setTimeout(resolve, 350)); },
  });
  t.after(unregister);
  const f = await fixture(t);
  await f.turn(f.instance);
  await f.instance.close();
  const server = require("../game-server.cjs").createGameServer({ root: f.build, logDir: f.root,
    systemModel: f.game, liveReplay: false, aiOpponent: { enabled: false } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/system`;
    const headers = { Authorization: `Bearer ${f.made.players.a.token}` };
    const start = performance.now(), response = await fetch(url + "/matches/" + f.made.matchId, { headers });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal((await response.json()).code, "MATCH_LOADING");
    assert.ok(performance.now() - start < 300);
    assert.equal((await fetch(url)).status, 200);
    let loaded;
    for (let i = 0; i < 20; i++) {
      const poll = await fetch(url + "/matches/" + f.made.matchId, { headers });
      loaded = await poll.json();
      if (poll.ok) break;
      assert.equal(poll.status, 503);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(loaded.turn, 1);
    assert.equal(loaded.own[0].x, 1);
  } finally { await server.shutdown(); }
});
