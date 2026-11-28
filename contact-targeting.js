(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ContactTargeting = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const addresses = new WeakMap(), baseAddressesCache = new WeakMap();
  const indexes = new WeakMap(), bubbleIndexes = new WeakMap(), bubbleScoped = new WeakSet();
  const evidenceEpoch = q => q.measurementEpoch ?? q.measurement?.epoch ?? q._measurement?.epoch ??
    q.provenance?.observedAt ?? q.epoch;
  const source = (q, receiverId) => (q.estimateReceiverId ?? q.originReceiverId ?? q.measurement?.originReceiverId ??
    q._measurement?.originReceiverId ?? q.origin?.observerId ?? q.ownerId ?? q.observerId) === receiverId ? "own" : "relayed";
  const bubbleSource = (q, receiverId) => (q.estimateReceiverId ?? q.originReceiverId ?? q.measurement?.originReceiverId ??
    q._measurement?.originReceiverId ?? q.origin?.observerId ?? receiverId) === receiverId ? "own" : "relayed";
  function escapeString(s) {
    let out = '"', last = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      if (ch === 34 || ch === 92 || ch < 32) {
        if (i > last) out += s.slice(last, i);
        if (ch === 34) out += '\\"';
        else if (ch === 92) out += '\\\\';
        else if (ch === 8) out += '\\b';
        else if (ch === 9) out += '\\t';
        else if (ch === 10) out += '\\n';
        else if (ch === 12) out += '\\f';
        else if (ch === 13) out += '\\r';
        else out += '\\u' + ch.toString(16).padStart(4, "0");
        last = i + 1;
      }
    }
    return last === 0 ? '"' + s + '"' : out + s.slice(last) + '"';
  }
  function encodeAtom(v) {
    if (typeof v === "string") return escapeString(v);
    if (v === null || v === undefined) return "null";
    if (typeof v === "number") return Number.isFinite(v) ? String(v === 0 ? 0 : v) : "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    return escapeString(String(v));
  }
  function encodePair(a, b) {
    return "[" + encodeAtom(a) + "," + encodeAtom(b) + "]";
  }
  function readJsonString(s, start) {
    if (s.charCodeAt(start) !== 34) return null;
    let i = start + 1, out = "", last = i;
    while (i < s.length) {
      const ch = s.charCodeAt(i);
      if (ch === 34) return { value: last === start + 1 ? s.slice(last, i) : out + s.slice(last, i), next: i + 1 };
      if (ch < 32) return null;
      if (ch === 92) {
        if (i > last) out += s.slice(last, i);
        const esc = s.charCodeAt(++i);
        if (esc === 34) out += '"';
        else if (esc === 92) out += '\\';
        else if (esc === 47) out += '/';
        else if (esc === 98) out += '\b';
        else if (esc === 102) out += '\f';
        else if (esc === 110) out += '\n';
        else if (esc === 114) out += '\r';
        else if (esc === 116) out += '\t';
        else if (esc === 117) {
          const hex = s.slice(i + 1, i + 5);
          if (hex.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) return null;
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else return null;
        last = i + 1;
      }
      i++;
    }
    return null;
  }
  function skipWs(s, i) {
    while (i < s.length) {
      const ch = s.charCodeAt(i);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) i++;
      else break;
    }
    return i;
  }
  function readJsonAtom(s, start) {
    const ch = s.charCodeAt(start);
    if (ch === 34) return readJsonString(s, start);
    if (s.startsWith("null", start)) return { value: null, next: start + 4 };
    if (s.startsWith("true", start)) return { value: true, next: start + 4 };
    if (s.startsWith("false", start)) return { value: false, next: start + 5 };
    const match = s.slice(start).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (match) return { value: Number(match[0]), next: start + match[0].length };
    return null;
  }
  function decodePair(s) {
    let i = skipWs(s, 0);
    if (s.charCodeAt(i) !== 91) return null;
    i = skipWs(s, i + 1);
    const first = readJsonAtom(s, i);
    if (!first) return null;
    i = skipWs(s, first.next);
    if (s.charCodeAt(i) !== 44) return null;
    i = skipWs(s, i + 1);
    const second = readJsonAtom(s, i);
    if (!second) return null;
    i = skipWs(s, second.next);
    if (s.charCodeAt(i) !== 93) return null;
    if (skipWs(s, i + 1) !== s.length) return null;
    return [first.value, second.value];
  }
  function baseRecord(q) {
    const origin = q.origin;
    let entry = baseAddressesCache.get(q);
    if (entry && entry.id === q.id && entry.origin === origin &&
        entry.aliases === q.aliases && entry.mergedFrom === q.mergedFrom &&
        entry.lineage === q.lineage && entry.lineageOrigins === q.lineageOrigins) return entry;
    const localIds = new Set();
    localIds.add(q.id);
    if (q.aliases) for (let i = 0; i < q.aliases.length; i++) localIds.add(q.aliases[i]);
    if (q.mergedFrom) for (let i = 0; i < q.mergedFrom.length; i++) localIds.add(q.mergedFrom[i]);
    const base = new Set(localIds);
    const addOrigin = original => {
      if (!original) return;
      base.add(original.trackId);
      if (typeof original.observerId === "string" && typeof original.trackId === "string")
        base.add("fleet:" + encodePair(original.observerId, original.trackId));
    };
    if (origin) addOrigin(origin);
    if (q.lineage) for (let i = 0; i < q.lineage.length; i++) addOrigin(q.lineage[i]);
    if (q.lineageOrigins) for (let i = 0; i < q.lineageOrigins.length; i++) addOrigin(q.lineageOrigins[i]);
    entry = { id: q.id, origin, aliases: q.aliases, mergedFrom: q.mergedFrom,
      lineage: q.lineage, lineageOrigins: q.lineageOrigins, localIds, base };
    baseAddressesCache.set(q, entry);
    return entry;
  }
  function contactAddresses(q) {
    const owner = q.ownerId ?? q.observerId, origin = q.origin;
    let entry = addresses.get(q);
    if (entry && entry.id === q.id && entry.owner === owner && entry.origin === origin &&
        entry.aliases === q.aliases && entry.mergedFrom === q.mergedFrom &&
        entry.lineage === q.lineage && entry.lineageOrigins === q.lineageOrigins) return entry.addresses;
    const rec = baseRecord(q);
    const result = new Set(rec.base);
    if (typeof owner === "string") {
      for (const id of rec.localIds) if (typeof id === "string")
        result.add("fleet:" + encodePair(owner, id));
    }
    addresses.set(q, { id: q.id, owner, origin, aliases: q.aliases, mergedFrom: q.mergedFrom,
      lineage: q.lineage, lineageOrigins: q.lineageOrigins, addresses: result });
    return result;
  }
  function matches(q, id, includeRetired = false, receiverId) {
    if (receiverId !== undefined) {
      if (typeof id === "string" && id.startsWith("receiver:")) {
        const address = decodePair(id.slice(9));
        if (!address || address[0] !== receiverId) return false;
        id = address[1];
      }
      if (!includeRetired && (q.mergedInto || q.supersededBy)) return false;
      const rec = baseRecord(q);
      if (typeof id === "string" && id.startsWith("fleet:")) {
        const address = decodePair(id.slice(6));
        if (!address) return false;
        return (address[0] === receiverId && rec.localIds.has(address[1])) || rec.base.has(id);
      }
      return rec.base.has(id);
    }
    if (typeof id === "string" && id.startsWith("receiver:")) {
      const address = decodePair(id.slice(9));
      if (!address || (q.ownerId ?? q.receiverId) !== address[0]) return false;
      id = address[1];
    }
    return (includeRetired || !q.mergedInto && !q.supersededBy) && contactAddresses(q).has(id);
  }
  function index(contacts) {
    let result = indexes.get(contacts);
    if (result) return result;
    result = new Map();
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if (q.mergedInto || q.supersededBy) continue;
      for (const id of contactAddresses(q)) {
        const old = result.get(id);
        if (!old) result.set(id, q);
        else if (Array.isArray(old)) old.push(q);
        else result.set(id, [old, q]);
      }
    }
    indexes.set(contacts, result);
    return result;
  }
  function bubbleIndex(contacts) {
    let result = bubbleIndexes.get(contacts);
    if (result) return result;
    result = new Map();
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if (q.mergedInto || q.supersededBy) continue;
      for (const id of baseRecord(q).base) {
        const old = result.get(id);
        if (!old) result.set(id, q);
        else if (Array.isArray(old)) old.push(q);
        else result.set(id, [old, q]);
      }
    }
    bubbleIndexes.set(contacts, result);
    return result;
  }
  function markBubbleScoped(contacts) {
    if (contacts) bubbleScoped.add(contacts);
    return contacts;
  }
  function isBubbleScoped(contacts) {
    return !!contacts && bubbleScoped.has(contacts);
  }
  function preserveBubbleScope(source, derived) {
    return isBubbleScoped(source) ? markBubbleScoped(derived) : derived;
  }
  function resolve(receiver, id, contacts, at) {
    if (typeof id === "string" && id.startsWith("receiver:")) {
      const address = decodePair(id.slice(9));
      if (!address || address[0] !== receiver.id) return;
      id = address[1];
    }
    let exactId = id, fleetOwner, fleetTrack;
    if (typeof id === "string" && id.startsWith("fleet:")) {
      const address = decodePair(id.slice(6));
      if (!address) return;
      fleetOwner = address[0];
      fleetTrack = address[1];
      exactId = fleetOwner === receiver.id ? fleetTrack : undefined;
    }
    const isBubble = bubbleScoped.has(contacts);
    let candidates;
    if (isBubble) {
      const bIdx = bubbleIndex(contacts);
      const claim = bIdx.get(id);
      if (fleetOwner !== undefined && fleetOwner === receiver.id) {
        const localClaim = bIdx.get(fleetTrack);
        if (!claim && !localClaim) return;
        const list = [];
        if (claim) {
          if (Array.isArray(claim)) for (let i = 0; i < claim.length; i++) list.push(claim[i]);
          else list.push(claim);
        }
        if (localClaim) {
          const add = q => {
            if (baseRecord(q).localIds.has(fleetTrack) && !list.includes(q)) list.push(q);
          };
          if (Array.isArray(localClaim)) for (let i = 0; i < localClaim.length; i++) add(localClaim[i]);
          else add(localClaim);
        }
        candidates = list;
      } else {
        candidates = Array.isArray(claim) ? claim : claim ? [claim] : null;
      }
    } else {
      const claim = index(contacts).get(id);
      candidates = Array.isArray(claim) ? claim : claim ? [claim] : null;
    }
    if (!candidates) return;
    let chosen, ambiguous = false;
    const src = isBubble ? bubbleSource : source;
    const layer = receiver.layer ?? 0;
    for (let i = 0; i < candidates.length; i++) {
      const q = candidates[i];
      if (q.mergedInto || q.supersededBy || (q.layer ?? 0) !== layer ||
          (!isBubble && (q.ownerId ?? q.observerId ?? receiver.id) !== receiver.id) ||
          !Number.isFinite(q.deliveredAt) || q.deliveredAt > at || evidenceEpoch(q) > at) continue;
      if (chosen && chosen.id === exactId && q.id !== exactId) continue;
      if (q.id === exactId && chosen?.id !== exactId) { chosen = q; ambiguous = false; continue; }
      if (chosen && chosen.id !== q.id) { ambiguous = true; continue; }
      if (!chosen || evidenceEpoch(q) > evidenceEpoch(chosen) ||
          evidenceEpoch(q) === evidenceEpoch(chosen) &&
          src(q, receiver.id) === "own" && src(chosen, receiver.id) !== "own") chosen = q;
    }
    return ambiguous ? undefined : chosen;
  }
  function pointing(receiver, part, contacts, at, friendlies = [], publicTarget, out = {}, predict) {
    out.target = undefined; out.unresolved = false;
    out.heading = part.heading; out.width = part.width;
    if (part.mode === "fixed" || part.mode === "off") return out;
    const isBubble = bubbleScoped.has(contacts);
    const layer = receiver.layer ?? 0;
    let target;
    if (part.targetId) {
      target = resolve(receiver, part.targetId, contacts, at) ||
        friendlies.find(q => q.id === part.targetId && !q.ended && q.alive !== false &&
          (q.layer ?? 0) === layer) || publicTarget?.(receiver, part.targetId, at);
    } else if (part.mode === "auto") {
      for (let i = 0; i < contacts.length; i++) {
        const q = contacts[i];
        if (q.kind === "track" && !q.mergedInto && !q.supersededBy &&
            (q.layer ?? 0) === layer && (isBubble || (q.ownerId ?? q.observerId ?? receiver.id) === receiver.id) &&
            q.deliveredAt <= at && evidenceEpoch(q) <= at) { target = q; break; }
      }
    }
    if (!target || (target.layer ?? 0) !== layer) {
      if (part.targetId) {
        out.unresolved = true;
        out.heading = 0; out.width = 2 * Math.PI;
      }
      return out;
    }
    out.target = target;
    const state = target.kind === "track" && target.covariance && predict ? predict(target, at) : target;
    const age = Math.max(0, at - (state.epoch ?? at));
    out.heading = target.kind === "bearing" ? target.bearing :
      Math.atan2(state.y + (state.vy || 0) * age - receiver.y, state.x + (state.vx || 0) * age - receiver.x);
    return out;
  }
  return { matches, resolve, pointing, evidenceEpoch, source, index, bubbleIndex, markBubbleScoped, isBubbleScoped, preserveBubbleScope, encodePair, decodePair,
    invalidate: contacts => { indexes.delete(contacts); bubbleIndexes.delete(contacts); } };
});
