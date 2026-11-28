"use strict";
const S = require("../../system-model.js"), Fleet = require("../../fleet-intelligence.js");
function probe() {
  const w = S.create(1573, 12, { rulesVersion: 18 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  w.ships = w.ships.filter(ship => ship.side === "a").slice(0, 3);
  if (w.ships.length !== 3) throw Error("Three own observers/receivers required");
  for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 1000000, y: 1000000,
    vx: 0, vy: 0, nextFleetReport: Infinity });
  const [first, filler, receiver] = w.ships;
  function send(ship, receivedAt, id) {
    Fleet.transmit(w, S, ship, "beacon", { observerId: ship.id, apertureId: `${ship.id}:probe-aperture`,
      receivedAt, evidenceId: id, x: ship.x, y: ship.y, anchored: false, layer: 0,
      spectrum: 0, spectrumSigma: .1, sigma: .001, bearing: .5 }, [receiver.id]);
  }
  for (const at of [100, 130, 145]) { w.time = at; send(first, at, `initial-${at}`); }
  w.time = 150; Fleet.advance(w, S);
  const initial = Fleet.snapshot(receiver).survey.mobile.tracklets.find(t => t.observerId === first.id)
    ?.rays.map(ray => ray.receivedAt) ?? [];
  for (let i = 0; i < 1024; i++) send(filler, 150, `filler-${i}`);
  w.time = 155; send(first, 115, "late-115");
  w.time = 156; Fleet.advance(w, S);
  const snapshot = Fleet.snapshot(receiver), mobile = snapshot.survey.mobile,
    times = mobile.tracklets.find(t => t.observerId === first.id)?.rays.map(ray => ray.receivedAt) ?? [],
    notes = mobile.reconciliations ?? [];
  return { kind: "ordinary-rules18-mobile-raw-window", fixture: "evicted-group-late-original-v1",
    syntheticBeacons: true, transport: "production Fleet EM", associationPolicy: mobile.associationPolicy,
    rawCount: snapshot.bearings.length, firstObserverRaw: snapshot.bearings.filter(ray => ray.observerId === first.id).length,
    initial, times, chronological: times.every((epoch, i) => !i || epoch >= times[i - 1]),
    historyUnavailable: notes.some(note => note.receivedAt === 115 && note.outcome === "history-unavailable") };
}
if (require.main === module) console.log(JSON.stringify(probe()));
module.exports = { probe };
