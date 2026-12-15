"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const F = require("../fleet-intelligence.js");
function fixture() {
  const ships = ["a-1", "a-2", "b-1"].map(id => ({ id, side: id[0], receivedIntel: {} }));
  ships.forEach(F.ensure);
  return { rulesVersion: 21, time: 30, ships, intel: { a: { contacts: [] }, b: { contacts: [] } } };
}
test("immutable retained records isolate receiver publications and stored evidence", () => {
  const w = fixture(), [a, b, enemy] = w.ships;
  const report = { id: 1, kind: "beacon", originId: a.id, observedAt: 10, sentAt: 11,
    data: { receivedAt: 10, anchored: true, spectrum: [1, 2], x: 100, y: 200 } };
  F.receive(w, a, report, { arrivedAt: 12, availableAt: 13 });
  F.receive(w, b, report, { arrivedAt: 20, availableAt: 21 });
  assert.throws(() => { a.receivedIntel.bearings[0].spectrum[0] = 99; }, TypeError);
  const first = F.snapshot(a), second = F.snapshot(b);
  assert.equal(first.bearings[0], a.receivedIntel.bearings[0], "publish the stored original, not a shadow copy");
  assert.throws(() => { first.bearings[0].spectrum[0] = 99; }, TypeError);
  assert.throws(() => { first.bearings.length = 0; }, TypeError);
  assert.equal(F.snapshot(a).bearings[0].spectrum[0], 1);
  assert.equal(second.bearings[0].spectrum[0], 1);
  assert.equal(a.receivedIntel.bearings[0].spectrum[0], 1);
  assert.equal(F.snapshot(enemy).bearings.length, 0);
  assert.equal(F.snapshot(a).bearings[0].provenance.observedAt, 10);
  assert.equal(second.bearings[0].provenance.arrivedAt, 20);
  assert.equal(second.bearings[0].deliveredAt, undefined);
  assert.notEqual(F.snapshot(a).bearings[0], second.bearings[0]);
  assert.equal(F.snapshot(b).bearings[0], second.bearings[0], "reuse this receiver's unchanged record");
});
test("survey publications share retained records and replace only after a fusion revision", () => {
  const w = fixture(), ship = w.ships[0];
  F.receive(w, ship, { id: 1, kind: "beacon", originId: ship.id, observedAt: 10, sentAt: 11,
    data: { receivedAt: 10, spectrum: [1, 2] } }, { arrivedAt: 12, availableAt: 13 });
  const ray = ship.receivedIntel.bearings[0];
  ship.receivedIntel.survey = { anchored: { bearings: [ray], lastReceivedAt: 10 },
    mobile: { originals: { 1: 10 }, tracks: [] } };
  const first = F.snapshot(ship), second = F.snapshot(ship);
  assert.equal(first.survey, second.survey);
  assert.equal(first.survey.anchored.bearings[0], first.bearings[0]);
  assert.equal(first.survey.mobile.originals, undefined);
  assert.throws(() => { first.survey.anchored.lastReceivedAt = 500; }, TypeError);
  const old = ship.receivedIntel.survey;
  assert.throws(() => { old.anchored.bearings[0].receivedAt = 20; }, TypeError);
  old.anchored.lastReceivedAt = 20;
  const next = F.snapshot(ship);
  assert.notEqual(first.survey, next.survey);
  assert.equal(first.survey.anchored.lastReceivedAt, 10);
  assert.equal(next.survey.anchored.lastReceivedAt, 20);
});
test("shared private estimator containers revise without mutating admitted survey records", () => {
  const S = require("../system-model.js"), w = fixture(), [ship, peer] = w.ships;
  w.rulesVersion = 21;
  for (const hull of w.ships) Object.assign(hull, { x: 0, y: 0, inventory: [{ hp: 1 }] });
  F.settleBubbles(w);
  const tracklet = { observerId: ship.id, rays: [{ receivedAt: 10, spectrum: [1, 2] }] };
  const mobile = { originals: { one: 10 }, tracklets: [tracklet], tracks: [] };
  F.ensure(ship).survey = { mobile };
  F.settleBubbles(w);
  const first = F.snapshot(ship), other = F.snapshot(peer);
  assert.equal(first.survey.mobile.tracklets[0], tracklet);
  assert.throws(() => { mobile.tracklets[0].rays[0].spectrum[0] = 3; }, TypeError);
  S.copySurveyState(ship.receivedIntel.survey);
  mobile.tracklets[0].rays.push(F.storeRecord({ receivedAt: 20 }));
  assert.equal(F.snapshot(ship).survey.mobile.tracklets[0].rays.length, 2);
  assert.equal(F.snapshot(peer).survey.mobile.tracklets[0].rays.length, 2);
  assert.equal(first.survey.mobile.tracklets[0].rays.length, 1);
  assert.equal(other.survey.mobile.tracklets[0].rays.length, 1);
  assert.equal(first.survey.mobile.tracklets[0].rays[0].receivedAt, 10);
  peer.x = 1000000; w.time++;
  F.settleBubbles(w);
  const detached = F.ensure(peer).survey.mobile;
  assert.notEqual(detached, F.ensure(ship).survey.mobile);
  assert.equal(detached.tracklets[0], F.ensure(ship).survey.mobile.tracklets[0]);
  S.copySurveyState(F.ensure(ship).survey);
  F.ensure(ship).survey.mobile.tracklets[0].rays.push(F.storeRecord({ receivedAt: 30 }));
  assert.equal(F.snapshot(ship).survey.mobile.tracklets[0].rays.length, 3);
  assert.equal(F.snapshot(peer).survey.mobile.tracklets[0].rays.length, 2);
});
test("contact revisions remain detached and never freshen evidence clocks", () => {
  const w = fixture(), [ship, peer] = w.ships;
  ship.receivedIntel.contacts.c = { id: "c", epoch: 10, measurementEpoch: 8,
    deliveredAt: 12, provenance: { observedAt: 8, arrivedAt: 11 }, covariance: [[1, 0], [0, 1]] };
  const first = F.snapshot(ship, { at: 30 });
  first.contacts[0].covariance[0][0] = 99;
  first.contacts[0].epoch = 29;
  assert.equal(F.snapshot(ship).contacts[0].covariance[0][0], 1);
  assert.equal(F.snapshot(peer).contacts.length, 0);
  ship.receivedIntel.contacts.c.x = 100;
  assert.equal(first.contacts[0].x, null);
  const next = F.snapshot(ship, { at: 40 });
  assert.equal(next.contacts[0].epoch, 10);
  assert.equal(next.contacts[0].measurementEpoch, 8);
  assert.equal(next.contacts[0].deliveredAt, 12);
  assert.equal(next.contacts[0].evidenceAge, 32);
});
test("receipt-list revisions retain old snapshots across append and capped eviction", () => {
  const w = fixture(), ship = w.ships[0];
  const send = id => F.receive(w, ship, { id, kind: "beacon", originId: ship.id,
    observedAt: 10, sentAt: 11, data: { receivedAt: 10, anchored: true } },
  { arrivedAt: 12, availableAt: 13 });
  for (let id = 1; id <= 1024; id++) send(id);
  const first = F.snapshot(ship);
  assert.equal(F.snapshot(ship).bearings, first.bearings);
  F.editRecordList(F.ensure(ship).bearings, rows => rows.shift());
  send(1025);
  const next = F.snapshot(ship);
  assert.notEqual(first.bearings, next.bearings);
  assert.equal(first.bearings[0].provenance.evidenceId, 1);
  assert.equal(next.bearings[0].provenance.evidenceId, 2);
  assert.equal(next.bearings.at(-1).provenance.evidenceId, 1025);
  assert.equal(first.bearings.length, 1024);
});
test("fusion replaces bound survey roots while retaining immutable prior publications and scalar facets", () => {
  const w = fixture(), [ship, local] = w.ships;
  w.rulesVersion = 21;
  for (const hull of w.ships) Object.assign(hull, { x: 0, y: 0, inventory: [{ hp: 1 }] });
  F.settleBubbles(w);
  const picture = F.ensure(ship);
  picture.survey = F.storeRecord({ nextId: 1, anchored: { lastReceivedAt: 10, bearings: [] }, mobile: { tracks: [] } });
  F.settleBubbles(w);
  local.receivedIntel.survey = F.storeRecord({ ...picture.survey, nextId: 99 });
  const first = F.snapshot(local);
  picture.surveyDirty = true;
  F.surveyReceiverAt(w, { triangulate(_, __, { intel }) {
    intel.anchored = { ...intel.anchored, lastReceivedAt: 20 };
  } }, ship, w.time);
  assert.equal(local.receivedIntel.survey.nextId, 99);
  assert.equal(F.snapshot(local).survey.anchored.lastReceivedAt, 20);
  assert.equal(first.survey.anchored.lastReceivedAt, 10);
});
test("versioned same-length replacement publishes frozen stored messages and operations", t => {
  const flags = require("../dev-flags.cjs").devFlags, previous = flags.checks;
  flags.checks = true; t.after(() => { flags.checks = previous; });
  for (const rulesVersion of [21]) {
    const w = fixture(), ship = w.ships[0];
    w.rulesVersion = rulesVersion;
    const send = (id, kind, data) => F.receive(w, ship,
      { id, kind, originId: ship.id, observedAt: 10, sentAt: 11, data }, { arrivedAt: 12 });
    send(1, "message", { text: "old" });
    send(2, "operation", { bodyId: "site", receivedAt: 10, activity: "old" });
    const first = F.snapshot(ship), stored = F.ensure(ship);
    assert.equal(first.messages[0], stored.messages[0]);
    assert.throws(() => { stored.messages[0].text = "bad"; }, TypeError);
    assert.throws(() => { stored.operations[`${ship.id}:site`].activity = "bad"; }, TypeError);
    F.editRecordList(stored.messages, messages => {
      messages[0] = F.storeRecord({ ...messages[0], text: "replacement" });
    });
    send(3, "operation", { bodyId: "site", receivedAt: 11, activity: "new" });
    const next = F.snapshot(ship);
    assert.notEqual(next.messages, first.messages);
    assert.equal(first.messages[0].text, "old");
    assert.equal(next.messages[0].text, "replacement");
    assert.equal(first.operations[0].activity, "old");
    assert.equal(next.operations[0], stored.operations[`${ship.id}:site`]);
    assert.equal(next.operations[0].activity, "new");
  }
});
test("bubble merges skip only immediately repeated aliased containers, matching a full fold", () => {
  const fs = require("node:fs"), Module = require("node:module");
  const load = transform => {
    const filename = require.resolve("../fleet-intelligence.js"), m = new Module(filename, module);
    m.filename = filename; m.paths = module.paths;
    m._compile(transform(fs.readFileSync(filename, "utf8")), filename);
    return m.exports;
  };
  const same = "same = value === previous || target !== undefined && value === target;";
  const counted = load(source => source.replace(same, `${same} if (same) module.exports.skips++;`));
  const full = load(source => { assert.ok(source.includes(same)); return source.replace(same, "same = false;"); });
  const run = Fleet => {
    const ships = ["a-1", "a-2", "a-3", "b-1"].map(id => ({ id, side: id[0], receivedIntel: {},
      x: id === "a-3" ? 1e7 : id === "b-1" ? -1e7 : 0, y: 0, inventory: [{ hp: 1 }] }));
    ships.forEach(Fleet.ensure);
    const w = { rulesVersion: 21, time: 30, ships, intel: { a: { contacts: [] }, b: { contacts: [] } } };
    Fleet.settleBubbles(w);
    const send = (ship, id, kind, data) => Fleet.receive(w, ship, { id, kind, originId: ship.id, observedAt: 10, sentAt: 11,
      data: { receivedAt: 10, ...data } }, { arrivedAt: 12, availableAt: 13 });
    send(ships[0], 1, "beacon", { anchored: true, spectrum: [1] });
    send(ships[1], 2, "operation", { bodyId: "site", activity: "dig" });
    send(ships[2], 3, "beacon", { anchored: true, spectrum: [2] });
    send(ships[2], 4, "operation", { bodyId: "other", activity: "watch" });
    ships[2].x = 0; w.time++;
    Fleet.settleBubbles(w);
    return ships.map(ship => JSON.stringify(Fleet.snapshot(ship)));
  };
  counted.skips = 0;
  const merged = run(counted);
  assert.deepEqual(merged, run(full));
  assert.ok(counted.skips > 0, "the shared bubble's aliased containers were folded once");
  assert.equal(merged[0], merged[2]);
  assert.equal(JSON.parse(merged[2]).bearings.length, 2);
  assert.equal(JSON.parse(merged[3]).bearings.length, 0);
});
