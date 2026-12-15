(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ContactTargeting = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const addresses = new WeakMap(), baseAddressesCache = new WeakMap();
  const indexes = new WeakMap(), bubbleIndexes = new WeakMap(), bubbleScoped = new WeakSet();
  const associationSeconds = 180;
  const evidenceEpoch = q => q.measurementEpoch ?? q.measurement?.epoch ?? q._measurement?.epoch ??
    q.provenance?.observedAt ?? q.exposureAt ?? q.epoch;
  const expired = (q, at) => at - evidenceEpoch(q) > associationSeconds;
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
  const referenceScope = id => id.startsWith("receiver:") ? "receiver" : id.startsWith("fleet:") ? "fleet" : "local";
  function parseReference(id) {
    if (typeof id !== "string" || !id) return null;
    const scope = referenceScope(id);
    if (scope === "local") return { scope, localId: id };
    const pair = decodePair(id.slice(scope.length + 1));
    return pair && typeof pair[0] === "string" && typeof pair[1] === "string" &&
      { scope, memberId: pair[0], localId: pair[1] } || null;
  }
  const address = (scope, memberId, localId) => `${scope}:${encodePair(memberId, localId)}`;
  function canonicalAddress(q, receiverId) {
    const origin = q.origin?.observerId ?? q.ownerId ?? q.receiverId ?? q.observerId ?? receiverId;
    return typeof origin === "string" ? address("fleet", origin, q.origin?.trackId ?? q.id) : q.id;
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
    const owner = q.ownerId ?? q.receiverId ?? q.observerId, origin = q.origin;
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
    if (typeof id !== "string" || !includeRetired && (q.mergedInto || q.supersededBy)) return false;
    const rec = baseRecord(q);
    if (referenceScope(id) === "local") return rec.base.has(id);
    const ref = parseReference(id);
    if (!ref) return false;
    const owner = receiverId ?? q.ownerId ?? q.receiverId ?? q.observerId;
    if (ref.scope === "receiver") return owner === ref.memberId && rec.base.has(ref.localId);
    return owner === ref.memberId && rec.localIds.has(ref.localId) ||
      rec.base.has(address("fleet", ref.memberId, ref.localId));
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
  function resolve(receiver, id, contacts, at, kinds, layer = receiver.layer ?? 0) {
    if (typeof id !== "string" || !id || !contacts.length) return;
    const scope = referenceScope(id), ref = scope === "local" ? null : parseReference(id);
    if (scope !== "local" && !ref) return;
    const held = ref?.memberId === receiver.id;
    if (ref?.scope === "receiver" && !held) return;
    let exactId = ref?.localId ?? id, fleetOwner, fleetTrack;
    if (ref?.scope === "fleet") {
      fleetOwner = ref.memberId;
      fleetTrack = ref.localId;
      exactId = undefined;
      id = address("fleet", fleetOwner, fleetTrack);
    } else if (ref) id = ref.localId;
    const isBubble = bubbleScoped.has(contacts);
    let candidates;
    if (isBubble) {
      const bIdx = bubbleIndex(contacts);
      const claim = bIdx.get(id);
      if (fleetOwner !== undefined && held) {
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
    if (held && fleetOwner !== undefined && !candidates.some(q => q.id !== fleetTrack && baseRecord(q).base.has(id)))
      exactId = fleetTrack;
    let chosen, ambiguous = false;
    const src = isBubble ? bubbleSource : source;
    for (let i = 0; i < candidates.length; i++) {
      const q = candidates[i];
      if (kinds && !kinds.includes(q.kind) || (q.layer ?? 0) !== layer ||
          (!isBubble && (q.ownerId ?? q.receiverId ?? q.observerId ?? receiver.id) !== receiver.id) ||
          !delivered(q, at, true)) continue;
      if (chosen && chosen.id === exactId && q.id !== exactId) continue;
      if (q.id === exactId && chosen?.id !== exactId) { chosen = q; ambiguous = false; continue; }
      if (chosen && chosen.id !== q.id) { ambiguous = true; continue; }
      if (!chosen || evidenceEpoch(q) > evidenceEpoch(chosen) ||
          evidenceEpoch(q) === evidenceEpoch(chosen) &&
          src(q, receiver.id) === "own" && src(chosen, receiver.id) !== "own") chosen = q;
    }
    return ambiguous ? undefined : chosen;
  }
  const pictureOwner = ship => ship.contactPictureOwnerId ?? ship.id;
  const samePicture = (a, b) => a && b && pictureOwner(a) === pictureOwner(b) && (a.layer ?? 0) === (b.layer ?? 0);
  function delivered(q, at, requireDelivery = false, identityOnly = false) {
    const observed = evidenceEpoch(q), state = q.stateEpoch ?? q.epoch;
    return !q.mergedInto && !q.supersededBy &&
      (Number.isFinite(q.deliveredAt) ? q.deliveredAt <= at : !requireDelivery) &&
      (!Number.isFinite(observed) || observed <= at) && (identityOnly || !Number.isFinite(state) || state <= at);
  }
  function cargoFixUsable(fix, epoch, deliveredAt, at, settledAt, layer = 0) {
    return fix && !fix.mergedInto && !fix.supersededBy && (fix.layer ?? 0) === layer &&
      Number.isFinite(fix.x) && Number.isFinite(fix.y) && Number.isFinite(fix.vx) && Number.isFinite(fix.vy) &&
      Number.isFinite(fix.epoch) && fix.epoch <= at && (fix.stateEpoch ?? fix.epoch) <= at &&
      Number.isFinite(deliveredAt) && deliveredAt <= at &&
      epoch <= at && epoch > settledAt && Number.isFinite(fix.positionSigma ?? 0) && (fix.positionSigma ?? 0) >= 0 &&
      Number.isFinite(fix.velocitySigma ?? 0) && (fix.velocitySigma ?? 0) >= 0;
  }
  function cargoFix(track, contact, at, handoff, layer = 0) {
    const settled = track?.settlement?.confirmedAt;
    const settledAt = settled <= at ? settled : -Infinity;
    const fix = track?.fix, fitAt = track?.lastReceivedAt ?? fix?.epoch;
    const survey = layer === 0 && fix?.kind === "mobile" && cargoFixUsable(fix, fitAt,
      track.deliveredAt ?? fix.deliveredAt ?? fitAt, at, settledAt) ? fix : null;
    const measuredAt = contact && evidenceEpoch(contact);
    if (contact?.kind === "cargo" && cargoFixUsable(contact, measuredAt, contact.deliveredAt ?? measuredAt, at, settledAt, layer) &&
        (!survey || measuredAt > fitAt)) return contact;
    return survey ?? (handoff && cargoFixUsable(handoff, evidenceEpoch(handoff), handoff.deliveredAt, at, settledAt, layer) ? handoff : undefined);
  }
  function cargoContacts(contacts, survey, at, ownerId) {
    const byId = new Map(), result = [];
    for (const q of contacts) if (q.kind === "cargo") byId.set(encodePair(q.layer ?? 0, q.id), { contact: q });
    for (const track of survey?.mobile?.tracks ?? []) {
      const key = encodePair(0, track.id), row = byId.get(key);
      if (row) row.track = track;
      else byId.set(key, { track });
    }
    for (const { track, contact } of byId.values()) {
      const fix = cargoFix(track, contact, at, undefined, contact?.layer ?? 0);
      if (fix) result.push(fix === contact ? fix : { ...fix, id: track.id, kind: "cargo", layer: 0,
        origin: fix.origin ?? track.origin, ownerId: fix.ownerId ?? ownerId,
        deliveredAt: track.deliveredAt ?? fix.deliveredAt ?? track.lastReceivedAt ?? fix.epoch });
    }
    return result;
  }
  // All decision consumers supply the same delivered scope. A holder qualification
  // is permission to use one picture, not permission to borrow another hull's estimate.
  function resolveReference(id, { at, receivers, receiverId = null, contactsFor, aliasesFor,
    kind, layer, requireDelivery = false, identityOnly = false, related, unowned = [] } = {}) {
    const ref = parseReference(id), wanted = receiverId === null ? null : receivers.find(s => s.id === receiverId);
    const holder = ref?.memberId === undefined ? null : receivers.find(s => s.id === ref.memberId);
    const pictures = new Map();
    const local = s => {
      if (!pictures.has(s)) pictures.set(s, contactsFor(s).filter(q => delivered(q, at, requireDelivery, identityOnly) &&
        (layer === undefined && !wanted || (q.layer ?? 0) === (layer ?? s.layer ?? 0)) && (!kind || q.kind === kind)));
      return pictures.get(s);
    };
    const choices = [], available = [];
    let via = "unresolved", lastLocalId, aliasAmbiguous = false;
    const add = (q, s) => ({ contact: q, receiverId: s.id, reference: canonicalAddress(q, pictureOwner(s)) });
    for (const s of wanted ? [wanted] : receiverId === null ? receivers : []) {
      const rows = local(s);
      for (const q of rows) available.push(add(q, s));
      if (!ref) continue;
      const holderRows = holder && holder !== s && samePicture(s, holder) ? local(holder) : null;
      const held = q => holder === s || holderRows?.some(other => q === other ||
        kind === "cargo" && !q.receiverLocal && !other.receiverLocal && q.id === other.id &&
          canonicalAddress(q, pictureOwner(s)) === canonicalAddress(other, pictureOwner(holder)));
      const canUseLocal = ref.scope === "local" || holder === s || !!holderRows;
      const store = aliasesFor?.(ref.scope === "local" ? s : holder ?? s) || {};
      let localResult = [], localVia;
      if (canUseLocal) {
        for (let next = ref.localId, seen = new Set(); typeof next === "string" && !seen.has(next);
          next = Object.hasOwn(store, next) ? store[next] : undefined) {
          seen.add(next);
          lastLocalId = next;
          const directly = rows.filter(q => q.id === next && (ref.scope === "local" || held(q)));
          if (store[next] === null && !directly.length) { aliasAmbiguous = true; break; }
          localResult = directly.length ? directly : rows.filter(q => ref.scope === "local" ?
            baseRecord(q).base.has(next) : held(q) && baseRecord(q).localIds.has(next));
          if (localResult.length) {
            localVia = next !== ref.localId ? "alias/merge" : directly.length ? "direct" : "delivered-lineage";
            break;
          }
        }
      }
      if (ref.scope === "fleet") {
        const canonical = address("fleet", ref.memberId, ref.localId);
        for (const q of rows) if ((canonicalAddress(q, pictureOwner(s)) === canonical ||
            baseRecord(q).base.has(canonical)) && !localResult.includes(q)) localResult.push(q);
        if (localResult.length) localVia ??= "delivered-lineage";
      }
      if (!localResult.length && wanted && ref.scope !== "receiver" && !aliasAmbiguous && related) {
        localResult = related(id, s, rows);
        if (localResult.length) localVia = "shared-evidence-association";
      }
      if (localResult.length) {
        for (const q of localResult) choices.push(add(q, s));
        via = localResult.length === 1 ? localVia : localVia === "shared-evidence-association" ?
          "ambiguous-shared-evidence" : "ambiguous-delivered-alias";
      }
    }
    if (receiverId === null && ref?.scope !== "receiver") for (const q of unowned) {
      if (delivered(q, at, requireDelivery, identityOnly) && (layer === undefined || (q.layer ?? 0) === layer) &&
          (!kind || q.kind === kind) && matches(q, id)) {
        choices.push({ contact: q, receiverId: null, reference: canonicalAddress(q) });
        via = "direct";
      }
    }
    const claims = new Map(), collisions = new Set();
    for (const { reference, receiverId, contact } of choices) {
      const key = encodePair(reference, receiverId), first = claims.get(key);
      if (first && first !== contact) collisions.add(reference);
      claims.set(key, contact);
    }
    const identity = entry => wanted || collisions.has(entry.reference) ? entry.contact : entry.reference;
    const distinct = new Map();
    for (const entry of choices) {
      const key = identity(entry), previous = distinct.get(key);
      const newer = (evidenceEpoch(entry.contact) ?? -Infinity) - (previous ? evidenceEpoch(previous.contact) ?? -Infinity : -Infinity);
      if (!previous || newer > 0 || newer === 0 &&
          source(entry.contact, entry.receiverId) === "own" && source(previous.contact, previous.receiverId) !== "own")
        distinct.set(key, entry);
    }
    const ambiguous = distinct.size > 1 || aliasAmbiguous && !distinct.size;
    const selected = !ambiguous && distinct.size === 1 ? distinct.values().next().value : null;
    return { contact: selected?.contact ?? null, reference: selected?.reference ?? null, entries: choices,
      via: ambiguous ? via.startsWith("ambiguous") ? via : "ambiguous-delivered-alias" : via,
      candidates: [...new Set(choices.map(row => row.contact.id))], ambiguous, lastLocalId,
      options: distinct.size ? [...distinct.values()] : available };
  }
  function referenceDetails(result, limit = 8) {
    const byReference = new Map();
    for (const row of result.options) {
      const list = byReference.get(row.reference);
      if (list) {
        if (!list.some(other => other.contact === row.contact)) list.push(row);
      } else byReference.set(row.reference, [row]);
    }
    const forms = [...byReference.values()].flatMap(rows => rows.map(({ reference, contact, receiverId }) => {
      const unique = rows.length === 1 && !result.options.some(other =>
        other.contact !== contact && other.reference !== reference && matches(other.contact, reference));
      return unique || receiverId === null ? reference : address("receiver", receiverId, contact.id);
    })).sort();
    return { candidates: forms.slice(0, limit), acceptedForms: forms.slice(0, limit),
      omittedCandidates: Math.max(0, forms.length - limit) };
  }
  function autoTrackStart(q, layer) {
    return q.kind === "track" && !q.mergedInto && !q.supersededBy && (q.layer ?? 0) === layer &&
      Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.deliveredAt) ?
      Math.max(q.deliveredAt, evidenceEpoch(q)) : Infinity;
  }
  function preferAutoTrack(q, best, layer, at) {
    return autoTrackStart(q, layer) <= at && !expired(q, at) &&
      (!best || evidenceEpoch(q) > evidenceEpoch(best) ||
        evidenceEpoch(q) === evidenceEpoch(best) && q.id < best.id);
  }
  function autoTrack(contacts, layer, at, ownerId) {
    let best;
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if ((ownerId === undefined || (q.ownerId ?? q.observerId ?? ownerId) === ownerId) &&
          preferAutoTrack(q, best, layer, at)) best = q;
    }
    return best;
  }
  function pointAt(receiver, part, target, at, out = {}, predict, predictionScratch) {
    out.target = undefined; out.unresolved = false;
    out.heading = part.heading; out.width = part.width;
    if (part.mode === "fixed" || part.mode === "off") return out;
    if (!target || (target.layer ?? 0) !== (receiver.layer ?? 0)) {
      if (part.targetId) {
        out.unresolved = true;
        out.heading = 0; out.width = 2 * Math.PI;
      }
      return out;
    }
    out.target = target;
    const state = target.kind === "track" && target.covariance && predict ? predict(target, at, predictionScratch) : target;
    const age = Math.max(0, at - (state.stateEpoch ?? state.epoch ?? at));
    out.heading = target.kind === "bearing" ? target.bearing :
      Math.atan2(state.y + (state.vy || 0) * age - receiver.y, state.x + (state.vx || 0) * age - receiver.x);
    return out;
  }
  const pinFallbacks = new WeakMap(), sensorPinFallbacks = new WeakMap();
  function withPinFallback(part, at, type = part?.type) {
    if (part?.pinExpiresAt == null || at < part.pinExpiresAt || !part.targetId ||
        part.mode === "fixed" || part.mode === "off") return part;
    // Installed mission records are replaced, not edited, when orders change.
    const sensor = type === "sensor", cache = sensor ? sensorPinFallbacks : pinFallbacks;
    let auto = cache.get(part);
    if (!auto) {
      auto = { ...part, mode: "auto", targetId: null,
        ...(sensor && { width: 2 * Math.PI }),
        ...(part.targetIds && { targetIds: null }),
        ...(part.firePolicy === "eliminate" && { firePolicy: "standard" }) };
      cache.set(part, auto);
    }
    return auto;
  }
  function pointing(receiver, part, contacts, at, friendlies = [], publicTarget, out, predict) {
    part = withPinFallback(part, at);
    const layer = receiver.layer ?? 0;
    let target;
    if (part.mode !== "fixed" && part.mode !== "off") {
      if (part.targetId) {
        target = resolve(receiver, part.targetId, contacts, at) ||
          friendlies.find(q => q.id === part.targetId && !q.ended && q.alive !== false &&
            (q.layer ?? 0) === layer) || publicTarget?.(receiver, part.targetId, at);
      } else if (part.mode === "auto") {
        target = autoTrack(contacts, layer, at, bubbleScoped.has(contacts) ? undefined : receiver.id);
      }
    }
    return pointAt(receiver, part, target, at, out, predict);
  }
  return { matches, resolve, resolveReference, referenceDetails, parseReference, referenceScope, address, canonicalAddress, delivered, pictureOwner,
    cargoFixUsable, cargoFix, cargoContacts,
    pointing, pointAt, withPinFallback, evidenceEpoch, expired, autoTrackStart, preferAutoTrack, autoTrack,
    source, index, bubbleIndex, markBubbleScoped, isBubbleScoped, preserveBubbleScope, encodePair, decodePair,
    invalidate: contacts => { indexes.delete(contacts); bubbleIndexes.delete(contacts); } };
});
