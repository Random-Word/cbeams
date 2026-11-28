"use strict";
const F = require("../../../fleet-intelligence.js");
const { S, hashJSON } = require("./support.cjs");

module.exports = async function relayAlias() {
  const w = S.create(1573, 73, { rulesVersion: 17 }), ships = ["a", "b", "c"].map(id => ({
    id, side: "a", alive: true, layer: 0, x: 0, y: 0, vx: 0, vy: 0, nextFleetReport: Infinity }));
  w.ships = ships;
  const [a, b, c] = ships;
  const data = { id: "track", kind: "track", layer: 0, x: 1000, y: 2, vx: 1, vy: 0,
    epoch: 0, receivedAt: 0, deliveredAt: 0, positionSigma: 1, observations: 3 };
  F.transmit(w, S, a, "contact", data, [b.id]);
  w.time = 2; F.advance(w, S);
  const first = F.snapshot(b).contacts[0], receipt = hashJSON(first.provenance);
  F.transmit(w, S, b, "contact", F.contact(first), [c.id]);
  w.time = 4; F.advance(w, S);
  const onward = F.snapshot(c).contacts[0];
  const relay = { id: onward.id, origin: onward.origin, sourceFrame: onward.estimateReceiverId,
    state: [onward.x, onward.y, onward.vx, onward.vy, onward.epoch, onward.observations],
    hops: onward.relayHops, path: onward.relayPath };
  relay.hiddenSourceExcluded = !Object.hasOwn(F.contact({ ...onward, truthBodyId: "not-delivered" }), "truthBodyId");
  F.transmit(w, S, c, "contact", F.contact(onward), [a.id, b.id]);
  w.time = 5; F.advance(w, S);
  const before = hashJSON(b.receivedIntel);
  const fresh = F.receive(w, b, { id: "other-hop", kind: "contact", originId: c.id, sentAt: 5,
    observedAt: 0, data: F.contact(onward) }, { at: 5, arrivedAt: 5 });
  const duplicate = { fresh, unchanged: before === hashJSON(b.receivedIntel),
    provenanceUnchanged: receipt === hashJSON(F.snapshot(b).contacts[0].provenance),
    deliveredAt: F.snapshot(b).contacts[0].deliveredAt,
    contacts: F.snapshot(b).contacts.length, observations: F.snapshot(b).contacts[0].observations,
    age: F.snapshot(b, { at: 201 }).contacts[0].evidenceAge,
    status: F.snapshot(b, { at: 201 }).contacts[0].status };
  // Use the ordinary SYSTEM association path for promotion, not a direct
  // invocation of the alias mutator.
  w.time = 5;
  w.pendingReports = [{ type: "contact", side: "a", availableAt: 5, data: {
    kind: "track", ownerId: b.id, sourceId: b.id, layer: 0, scanId: "local",
    epoch: 5, receivedAt: 5, bearing: 0, bearingSigma: .001,
    x: 1005, y: 2, positionSigma: 1 } }];
  S.deliver(w);
  const survivorId = F.resolveContactId(b, first.id), survivor = F.snapshot(b).contacts[0];
  const alias = { changed: survivorId !== first.id, local: !survivorId.startsWith("report:"),
    liveContacts: F.snapshot(b).contacts.length, origin: survivor.origin.observerId,
    lineage: survivor.lineage, retired: b.receivedIntel.retiredContacts[first.id].supersededBy === survivorId,
    bindingsAgree: Object.values(b.receivedIntel.originContacts).every(id => id === survivorId),
    retiredVisible: Object.hasOwn(F.snapshot(b).retiredContacts, first.id) };
  return { relay, duplicate, alias, digest: hashJSON(w) };
};
