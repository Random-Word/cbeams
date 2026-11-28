"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Bubbles = require("../fleet-contact-bubbles.js");
const Fleet = require("../fleet-intelligence.js");
const JsonSnapshot = require("../json-snapshot.js");
const S = require("../system-model.js");
const devFlags = require("../dev-flags.cjs");

test("unionContacts 3-way merge updates observation index so third picture merges instead of duplicating", () => {
  const aliases = {};
  const list1 = [{ id: "A", observationId: 101, measurementEpoch: 10, x: 1, y: 0 }];
  const list2 = [{ id: "A", observationId: 202, measurementEpoch: 20, x: 2, y: 0 }];
  const list3 = [{ id: "B", observationId: 202, measurementEpoch: 20, x: 2, y: 0 }];
  const merged = Bubbles.unionContacts([list1, list2, list3], aliases, q => ({ ...q }));
  assert.equal(merged.length, 1, "B shares obs 202 with updated A and must merge into A");
  assert.equal(merged[0].id, "A");
  assert.equal(merged[0].observationId, 202);
  assert.equal(aliases.B, "A");
  assert.ok(merged[0].mergedFrom.includes("B"));
});

test("bubble merge preserves delivered messages from non-root pictures without dropping them", () => {
  const w = S.create(1573, 19, { rulesVersion: 20 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ships = w.ships.filter(s => s.side === "a").slice(0, 2);
  // Separate them initially into two distinct bubbles.
  ships[0].layer = 0; ships[0].x = 0; ships[0].y = 0;
  ships[1].layer = 0; ships[1].x = 400000; ships[1].y = 0;
  Fleet.settleBubbles(w, S);
  assert.notEqual(Bubbles.groupFor(w.contactBubbles, ships[0].id)?.id, Bubbles.groupFor(w.contactBubbles, ships[1].id)?.id);

  // Deliver a message to ships[1] (which will be the non-root member on merge).
  const msg = { id: "msg-1", kind: "status", text: "delivered-to-b", provenance: { evidenceId: "ev-msg-1", observedAt: 5 } };
  ships[1].receivedIntel.messages.push(msg);
  ships[1].receivedIntel.seen["ev-msg-1"] = 5;

  // Move ships[1] inside JOIN distance of ships[0] and settle bubbles at a later epoch.
  ships[1].x = 50000; ships[1].y = 0; w.time = 10;
  Fleet.settleBubbles(w, S);
  assert.equal(Bubbles.groupFor(w.contactBubbles, ships[0].id)?.id, Bubbles.groupFor(w.contactBubbles, ships[1].id)?.id);
  const retained = ships[1].receivedIntel.messages.filter(m => m.id === "msg-1");
  assert.equal(retained.length, 1, "merged bubble picture must retain delivered messages from non-root members");
});

test("json-snapshot quoteText escapes lone UTF-16 surrogates identically to JSON.stringify", () => {
  const cases = [
    "\ud800",
    "\ud801",
    "\udfff",
    "\ufffd",
    "a\ud800b\udc00c",
    "\ud83d\ude80", // valid surrogate pair (rocket emoji)
    "\ud83d\ud83d\ude80\ude80", // lone high + valid pair + lone low
  ];
  for (const s of cases) {
    const expected = crypto.createHash("sha256").update(JSON.stringify({ s })).digest("hex");
    assert.equal(JsonSnapshot.hashValue({ s }), expected, `hash mismatch for ${JSON.stringify(s)}`);
  }
  assert.notEqual(JsonSnapshot.hashValue({ s: "\ud800" }), JsonSnapshot.hashValue({ s: "\ud801" }));
  assert.notEqual(JsonSnapshot.hashValue({ s: "\ud800" }), JsonSnapshot.hashValue({ s: "\ufffd" }));
});

test("clockContactMetadata reuses cached clocked metadata in production when devFlags.checks is false", () => {
  const prev = devFlags.devFlags.checks;
  devFlags.setDevFlags({ checks: false });
  try {
    const w = S.create(1573, 23, { rulesVersion: 20 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
    const ship = w.ships[0];
    const frozenMeasurement = Object.freeze({ epoch: 12, receivedAt: 13, deliveredAt: 14 });
    // Store contact via Fleet so snapshotRecords marks the record as owned immutable.
    const raw = { id: "c-prod-cache", ownerId: ship.id, kind: "track", layer: 0,
      x: 100, y: 200, vx: 1, vy: 2, epoch: 12, measurementEpoch: 12, deliveredAt: 14,
      measurement: frozenMeasurement };
    Fleet.setContact(ship.receivedIntel, raw.id, raw);
    const stored = ship.receivedIntel.contacts["c-prod-cache"];
    assert.equal(Fleet.isSnapshotRecord(stored), true);
    assert.equal(Fleet.isSnapshotRecord(stored.measurement), true);
    const first = S.contactClock(stored, 100);
    const second = S.contactClock(stored, 100);
    assert.equal(first.measurement.epoch, 112);
    assert.equal(second.measurement.epoch, 112);
    assert.equal(first.measurement, second.measurement,
      "production contactClock should reuse cached clocked metadata for owned snapshot records");
  } finally {
    devFlags.setDevFlags({ checks: prev });
  }
});
