"use strict";
const serialized = new WeakMap();
const RECENT_LINEAGE = 8;
function contact(value, origins, originIds) {
  if (!Array.isArray(value.lineage) || value.lineage.length <= RECENT_LINEAGE) return value;
  const refs = new Set();
  for (const origin of value.lineage)
    if (origin) {
      const key = JSON.stringify([origin.observerId, origin.trackId]);
      if (!originIds.has(key)) {
        originIds.set(key, origins.length);
        origins.push({ observerId: origin.observerId, trackId: origin.trackId });
      }
      refs.add(originIds.get(key));
    }
  return { ...value, lineage: value.lineage.slice(-RECENT_LINEAGE),
    lineageOriginRefs: [...refs],
    lineageOmitted: (value.lineageOmitted || 0) + value.lineage.length - RECENT_LINEAGE,
    details: { kind: "contact", id: value.id, facet: "full" } };
}
function compact(observation) {
  const contactOrigins = [], originIds = new Map(), receiverIntel = [], stores = new Map();
  const fields = ["survey", "bearings", "friendly", "operations", "messages", "captureStatus"];
  for (const ship of observation.own || []) for (const field of fields) {
    const value = ship.receivedIntel?.[field];
    if (value === undefined) continue;
    const key = field + "\0" + JSON.stringify(value);
    if (!stores.has(key)) stores.set(key, { field, value, receivers: [] });
    stores.get(key).receivers.push(ship.id);
  }
  const shared = new Map();
  for (const [key, store] of stores) if (store.receivers.length > 1) {
    shared.set(key, receiverIntel.length); receiverIntel.push(store);
  }
  return { ...observation, observationFormat: "routine-v1",
    fullEvidence: { method: "POST", endpoint: "inspect",
      args: { kind: "evidence", facet: "full" },
      paging: "Named inspect cursors; controller read_page retains lossless oversized results." },
    contacts: (observation.contacts || []).map(value => contact(value, contactOrigins, originIds)),
    contactOrigins, receiverIntel,
    own: (observation.own || []).map(ship => {
      if (!ship.receivedIntel) return ship;
      const { contacts, ...intel } = ship.receivedIntel;
      const refs = {};
      for (const field of fields) if (intel[field] !== undefined) {
        const key = field + "\0" + JSON.stringify(intel[field]);
        if (shared.has(key)) { refs[field] = shared.get(key); delete intel[field]; }
      }
      return { ...ship, receivedIntel: { ...intel,
        ...(Object.keys(refs).length ? { shared: refs } : {}),
        ...(intel.retiredContacts ? { retiredContacts: Object.fromEntries(
          Object.entries(intel.retiredContacts).map(([id, value]) => [id, contact(value, contactOrigins, originIds)])) } : {}),
        contactsOmitted: Object.keys(contacts || {}).length,
        contactsSource: { field: "contacts", ownerId: ship.contactPictureOwnerId ?? ship.id },
        details: { kind: "evidence", facet: "full" } } };
    }) };
}
function serialize(value) {
  if (!serialized.has(value)) return JSON.stringify(value);
  let text = serialized.get(value);
  if (text === undefined) { text = JSON.stringify(value); serialized.set(value, text); }
  return text;
}
function cache(value) { serialized.set(value, undefined); return value; }
// Adds one volatile top-level field without reserializing a cached observation.
function extend(value, key, extra) {
  const next = { ...value, [key]: extra };
  if (serialized.has(value)) serialized.set(next, serialize(value).slice(0, -1) + "," + JSON.stringify(key) + ":" + JSON.stringify(extra) + "}");
  return next;
}
module.exports = { compact, serialize, cache, extend, RECENT_LINEAGE };
