"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), { config } = require("./helpers/long-contact-approach.cjs");

test("220-second noisy four-hull approach retains bounded receiver-local track hypotheses", async t => {
  const c = config(), run = C.createInteractiveRun(c, { retainContacts: true, frameHistory: false });
  t.after(() => run.close());
  await run.start();
  const created = new Map(), seen = new Set(), counts = [];
  for (let time = 20; time <= 220; time += 20) {
    const chunk = await run.advance({}, 20), row = { time };
    for (const e of chunk.events.filter(e => e.type === "track")) created.set(e.actorId, (created.get(e.actorId) || 0) + 1);
    for (const m of chunk.observations) {
      const key = `${m.receiverId}:${m.observationId}`;
      assert.equal(seen.has(key), false, "relay copies cannot be assimilated twice by a receiver");
      seen.add(key);
    }
    for (const b of c.bodies.filter(b => b.team === "friendly")) {
      const tracks = chunk.frame.contacts.filter(q => q.observerId === b.id && q.kind === "track");
      row[b.id] = tracks.length;
      assert.ok(tracks.length <= 12, `${time}s ${b.id}: ${tracks.length} retained tracks for four targets`);
      assert.ok(tracks.every(q => q.ownerId === b.id || q.ownerId === undefined));
    }
    counts.push(row);
  }
  assert.ok([...created.values()].every(n => n <= 16), "bounded count must not come from hiding merged/stale creations");
  assert.ok(seen.size > 2000, "exercise repeated local returns and EM relay fan-out, not an undetected approach");
  t.diagnostic(JSON.stringify(counts));
});

test("precise-range noisy-bearing approach preserves two close co-resolved targets without radial bias", async t => {
  const c = config({ receivers: 1, targets: 2, radialSeparation: 1 });
  const receiver = c.bodies.find(b => b.team === "friendly"), targets = c.bodies.filter(b => b.team === "enemy");
  const run = C.createInteractiveRun(c, { retainContacts: true, frameHistory: false });
  t.after(() => run.close());
  await run.start();
  let latest, scans = 0, error = 0, fixes = 0, normalizedSquaredError = 0;
  for (let time = 20; time <= 220; time += 20) {
    const chunk = await run.advance({}, 20); latest = chunk.frame;
    const perScan = new Map();
    for (const e of chunk.events.filter(e => e.type === "detect" && e.actorId === receiver.id)) {
      if (!perScan.has(e.scanId)) perScan.set(e.scanId, []);
      perScan.get(e.scanId).push(e.contactId);
    }
    for (const ids of perScan.values()) {
      assert.equal(ids.length, 2, "one scan must retain both range-resolved physical returns");
      assert.equal(new Set(ids).size, 2, "distinct same-exposure returns cannot update one track");
      scans++;
    }
    for (const m of chunk.observations.filter(m => m.kind === "track" && m.receiverId === receiver.id && !m.transport)) {
      const target = targets.reduce((a, b) => Math.abs(a.x + a.vx * m.epoch - receiver.x - m.incomingRange) <
        Math.abs(b.x + b.vx * m.epoch - receiver.x - m.incomingRange) ? a : b);
      const dx = m.x - target.x - target.vx * m.epoch;
      error += dx; fixes++;
      normalizedSquaredError += dx ** 2 / m.positionCovariance[0][0];
    }
    assert.ok(chunk.frame.contacts.filter(q => q.observerId === receiver.id && q.kind === "track").length <= 6);
  }
  assert.ok(scans > 200);
  assert.ok(Math.abs(error / fixes) < .1, `radial conversion bias ${error / fixes} km`);
  assert.ok(normalizedSquaredError / fixes < 2, "reported radial covariance must cover actual noisy-ellipse errors");
  const maintained = latest.contacts.filter(q => q.observerId === receiver.id && q.kind === "track" && q.observations > 100);
  for (const target of targets) assert.ok(maintained.some(q => Math.abs(q.x - target.x - target.vx * latest.time) < .4),
    "each close target retains a maintained, correctly located hypothesis");
});
