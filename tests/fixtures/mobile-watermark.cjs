"use strict";
const S = require("../../system-model.js"), Fleet = require("../../fleet-intelligence.js");
function run(batched, inspect) {
  const w = S.create(1573, 12, { rulesVersion: 18 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  w.ships = w.ships.filter(ship => ship.side === "a").slice(0, 3);
  if (w.ships.length !== 3) throw Error("Three own observers/receivers required");
  for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 1000000, y: 1000000, vx: 0, vy: 0, nextFleetReport: Infinity });
  const [near, far, receiver] = w.ships;
  far.x = 3000000;
  for (const receivedAt of [100, 115, 130]) {
    w.time = receivedAt;
    for (const ship of [near, far]) {
      let epoch = receivedAt;
      for (let i = 0; i < 3; i++)
        epoch = receivedAt - Math.hypot(2000000 + epoch * 20 - ship.x, 1500000 + epoch * 12 - ship.y) / S.RULES.lightSpeed;
      const data = { observerId: ship.id, apertureId: `${ship.id}:probe-aperture`, receivedAt,
        x: ship.x, y: ship.y, anchored: false, layer: 0, spectrum: 0, spectrumSigma: .1, sigma: .0001,
        bearing: Math.atan2(1500000 + epoch * 12 - ship.y, 2000000 + epoch * 20 - ship.x) };
      Fleet.transmit(w, S, ship, "beacon", data, [receiver.id]);
    }
    if (!batched) {
      w.time = receivedAt + .1; Fleet.advance(w, S);
      w.time = receivedAt + 8; Fleet.advance(w, S);
    }
  }
  w.time = 138; Fleet.advance(w, S);
  const result = Fleet.snapshot(receiver), mobile = result.survey.mobile;
  if (inspect) return inspect(w, receiver, result);
  return { delivery: batched ? "one-final-fusion" : "ordinary-interleaved-EM-arrivals",
    rawBearings: result.bearings.length, receptionEpochs: result.bearings.map(ray => ray.receivedAt),
    tracklets: mobile.tracklets.length, associatedBearings: mobile.tracklets.reduce((sum, tail) => sum + tail.rays.length, 0),
    cargoTracks: mobile.tracks.length, associationPolicy: mobile.associationPolicy ?? null,
    association: mobile.tracklets.map(tail => tail.rays.map(ray => [ray.observerId, ray.receivedAt, ray.bearing])),
    trackFixes: mobile.tracks.map(track => [track.id, track.fix.x, track.fix.y, track.fix.vx, track.fix.vy, track.fix.epoch]),
    delayedObserverInRaw: result.bearings.some(ray => ray.observerId === far.id),
    delayedObserverAssociated: mobile.tracklets.some(tail => tail.observerId === far.id) };
}
function probe() {
  const interleaved = run(false), batched = run(true);
  const parity = ["tracklets", "associatedBearings", "cargoTracks", "association", "trackFixes"]
    .every(key => JSON.stringify(interleaved[key]) === JSON.stringify(batched[key]));
  return { kind: "ordinary-rules18-mobile-watermark", fixture: "three-private-observers-synthetic-mobile-rays-v1",
    syntheticBeacons: true, transport: "production Fleet EM",
    status: interleaved.delayedObserverInRaw && !interleaved.delayedObserverAssociated &&
      batched.delayedObserverAssociated ? "REPRODUCED" : "NOT_REPRODUCED", parity, interleaved, batched };
}
if (require.main === module) console.log(JSON.stringify(probe()));
module.exports = { probe, receiverFixture: () => run(true, (w, ship, intel) => ({ w, ship, intel })) };
