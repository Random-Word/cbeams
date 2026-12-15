"use strict";
const Combat = require("./combat-model.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const Parameters = require("./ordinary-parameters.js");
const { devFlags: development } = require("./dev-flags.cjs");
const hullPictures = new WeakMap();
const hullLocals = new WeakMap();
const pictureLocals = new WeakMap();
const wrappedPictures = new WeakSet();
const bubbleAdapters = new WeakMap();
const tacticalPictures = new WeakMap(), tacticalImports = new WeakMap();
const surveyRayExpiries = new WeakMap();
const SURVEY_RETENTION_SECONDS = 1800;
const surveyRayLive = (at, receivedAt) => at - receivedAt < SURVEY_RETENTION_SECONDS;
const contactSupportAt = q => Math.max(Combat.contactEvidenceEpoch(q) ?? -Infinity,
  q.deliveredAt ?? q.receivedAt ?? -Infinity);
const bubbleFields = ["contacts", "bearings", "operations", "messages", "captureStatus", "seen", "survey", "surveyDirty",
  "contactAliases", "retiredContacts", "lastKnownContacts", "lastKnownContactsOmitted", "experimentFacts", "evidenceRevision"];
const optionalBubbleFields = ["captureStatus", "survey", "surveyDirty", "retiredContacts",
  "lastKnownContacts", "lastKnownContactsOmitted", "experimentFacts", "evidenceRevision"];
function registerPictureLocal(ship, local, picture) {
  const prev = hullPictures.get(ship);
  const prevLocal = hullLocals.get(ship);
  if (prev && prevLocal && (prev !== picture || prevLocal !== local)) pictureLocals.get(prev)?.delete(prevLocal);
  hullPictures.set(ship, picture);
  hullLocals.set(ship, local);
  let locals = pictureLocals.get(picture);
  if (!locals) pictureLocals.set(picture, locals = new Set());
  locals.add(local);
}
function syncPictureField(picture, key) {
  const locals = pictureLocals.get(picture);
  if (!locals) return;
  const shouldEnum = picture[key] !== undefined;
  for (const local of locals) {
    const desc = Object.getOwnPropertyDescriptor(local, key);
    if (!desc?.get || desc.enumerable !== shouldEnum) bindBubbleField(local, picture, key);
  }
}
function wrapOptionalField(picture, key) {
  let current = picture[key];
  const define = (enumerable, appendKey) => {
    if (appendKey) delete picture[key];
    Object.defineProperty(picture, key, {
      enumerable, configurable: true,
      get() { return current; },
      set(value) {
        if (current === value) return;
        const wasDefined = current !== undefined;
        const isDefined = value !== undefined;
        current = value;
        if (isDefined !== wasDefined) {
          define(isDefined, isDefined && !enumerable);
          syncPictureField(picture, key);
        }
      },
    });
  };
  const existing = Object.getOwnPropertyDescriptor(picture, key);
  const shouldEnum = current !== undefined;
  define(shouldEnum, shouldEnum && (!existing || !existing.enumerable));
}
function wrapOptionalFields(picture) {
  if (!picture || wrappedPictures.has(picture)) return picture;
  wrappedPictures.add(picture);
  for (let i = 0; i < optionalBubbleFields.length; i++) wrapOptionalField(picture, optionalBubbleFields[i]);
  return picture;
}
const touchContacts = intel => {
  intel.evidenceRevision = (intel.evidenceRevision || 0) + 1;
};
function bindBubbleField(local, picture, key) {
  const existing = Object.getOwnPropertyDescriptor(local, key);
  const shouldEnum = picture[key] !== undefined;
  if (shouldEnum && (!existing || !existing.enumerable)) delete local[key];
  Object.defineProperty(local, key, {
    enumerable: shouldEnum, configurable: true,
    get() { return picture[key]; },
    set(value) {
      if (picture[key] === value) return;
      picture[key] = value;
      if (key === "contacts" || key === "contactAliases") touchContacts(picture);
    },
  });
}
function shipByIdMap(w) {
  const map = new Map();
  for (let i = 0; i < w.ships.length; i++) map.set(w.ships[i].id, w.ships[i]);
  return map;
}
function shipSide(w) {
  let byId = null;
  return id => {
    if (!byId) byId = shipByIdMap(w);
    const ship = byId.get(id);
    return ship && Bubbles.side(ship);
  };
}
function settleBubbles(w) {
  const state = w.contactBubbles ||= Bubbles.create();
  let adapter = bubbleAdapters.get(w);
  if (!adapter) bubbleAdapters.set(w, adapter = {
    make: ship => {
      const src = ship.receivedIntel || {};
      const out = { contacts: {}, bearings: [], operations: {}, messages: [], seen: {}, contactAliases: {} };
      for (const [k, v] of Object.entries(src)) if (v !== undefined) out[k] = v;
      out.contacts ||= {}; out.bearings ||= []; out.operations ||= {}; out.messages ||= [];
      out.seen ||= {}; out.contactAliases ||= {};
      return wrapOptionalFields(out);
    },
    merge: pictures => {
      const picture = pictures[0];
      if (pictures.every(p=>p===picture)) return picture;
      // Fresh pictures of hulls already bound to a picture alias its very containers. Folding the
      // same container again immediately after itself (or into itself) is an exact no-op; skip it.
      const repeat = (key, target) => {
        let previous;
        return p => {
          const value = p[key], same = value === previous || target !== undefined && value === target;
          previous = value;
          return same;
        };
      };
      const aliases = {}, repeatedAliases = repeat("contactAliases");
      for (const p of pictures) if (!repeatedAliases(p)) for (const [from, to] of Object.entries(p.contactAliases || {}))
        aliases[from] = from in aliases && aliases[from] !== to ? null : to;
      const repeatedContacts = repeat("contacts");
      const contactLists = pictures.filter(p => !repeatedContacts(p)).map(p => Object.values(p.contacts || {}));
      // Preserve live borrowed (non-snapshot) records unfrozen; re-freeze every thawed or newly synthesized record.
      const borrowed = new Set();
      for (const list of contactLists) for (const q of list) if (!snapshotRecords.has(q)) borrowed.add(q);
      const writable = q => {
        if (!snapshotRecords.has(q)) return q;
        return { ...q };
      };
      const contacts = Bubbles.unionContacts(contactLists, aliases, writable).map(writable);
      picture.contactAliases = aliases;
      picture.contacts = Object.fromEntries(contacts.map(q => [q.id, q]));
      let sweeps;
      for (const p of pictures) for (const id in p.tacticalSweeps) {
        const mark = p.tacticalSweeps[id], q = picture.contacts[id];
        if (q && contactSupportAt(q) <= mark.at && !(sweeps?.[id]?.at >= mark.at))
          (sweeps ||= Object.create(null))[id] = mark;
      }
      if (sweeps) picture.tacticalSweeps = sweeps;
      else delete picture.tacticalSweeps;
      touchContacts(picture);
      const bearings = new Map(), messages = new Map();
      const repeatedSeen = repeat("seen", picture.seen), repeatedOperations = repeat("operations", picture.operations),
        repeatedBearings = repeat("bearings"), repeatedMessages = repeat("messages");
      const messageKey = m => m?.provenance?.evidenceId ?? m?.observationId ?? m?.evidenceId ?? m?.id;
      for (const p of pictures) {
        if (!repeatedSeen(p)) Object.assign(picture.seen, p.seen);
        if (!repeatedOperations(p)) Object.assign(picture.operations, p.operations);
        if (!repeatedBearings(p))
          for (const b of p.bearings) bearings.set(b.provenance?.evidenceId ?? b.observationId ?? b.evidenceId, b);
        if (!repeatedMessages(p) && p.messages) {
          for (const m of p.messages) {
            const key = messageKey(m);
            if (key != null) { if (!messages.has(key)) messages.set(key, m); }
            else messages.set(Symbol(), m);
          }
        }
      }
      let captureStatus;
      for (const p of pictures) if (p.captureStatus) for (const row of Object.values(p.captureStatus))
        storeCaptureStatus(captureStatus ||= {}, row);
      if (captureStatus) picture.captureStatus = captureStatus;
      picture.bearings = [...bearings.values()];
      picture.messages = [...messages.values()];
      picture.surveyDirty = true;
      const coalescence = Combat.coalesceTracks(contacts, w.time, [], q => q, true);
      if (coalescence.merges.length) {
        for (const m of coalescence.merges) picture.contactAliases[m.retiredId] = m.survivorId;
      }
      if (Object.keys(picture.contactAliases).length) {
        Bubbles.normalizeAliases(picture.contactAliases, new Set(Object.keys(picture.contacts)));
      }
      for (const q of contacts) {
        if (picture.contacts[q.id] === q && !snapshotRecords.has(q) && !borrowed.has(q)) {
          picture.contacts[q.id] = storedContact(q);
        }
      }
      if (w.mode !== "tactical" && contacts.some(q => q._passiveRays || q._crossFix)) passiveDirty.add(picture);
      return picture;
    },
    bind: (ship, picture) => {
      wrapOptionalFields(picture);
      const local = ship.receivedIntel ||= {};
      ship.contactBubbleVersion = 20;
      registerPictureLocal(ship, local, picture);
      for (const key of bubbleFields) bindBubbleField(local, picture, key);
      local.friendly ||= {};
    },
    release: ship => {
      const prev = hullPictures.get(ship);
      hullPictures.delete(ship);
      const local = ship.receivedIntel;
      if (prev && local) pictureLocals.get(prev)?.delete(local);
      if (!local) return;
      const definedEntries = [];
      for (const key of bubbleFields) {
        const value = local[key];
        if (value === undefined) delete local[key];
        else definedEntries.push([key, value]);
      }
      const frozen = Bubbles.copy(Object.fromEntries(definedEntries), new Map(), value => snapshotRecords.has(value));
      for (const key of Object.keys(frozen)) {
        Object.defineProperty(local, key, {
          value: frozen[key], enumerable: true, writable: true, configurable: true,
        });
      }
    },
    copyPicture: picture => {
      // A split picture owns fresh copies of mutable contacts (including borrowed native ones); store them frozen.
      const copy = Bubbles.copy(picture, new Map(), value => snapshotRecords.has(value));
      for (const q of Object.values(copy.contacts || {})) immutableRecord(q);
      if (w.mode !== "tactical" && Object.values(copy.contacts || {}).some(q => q._passiveRays || q._crossFix))
        passiveDirty.add(copy);
      return wrapOptionalFields(copy);
    },
  });
  Bubbles.settle(state, w.ships, w.time, adapter);
  for (let g = 0; g < state.groups.length; g++) {
    const group = state.groups[g], picture = group.picture, members = group.members;
    if (!wrappedPictures.has(picture)) wrapOptionalFields(picture);
    const locals = pictureLocals.get(picture);
    for (let m = 0; m < members.length; m++) {
      const ship = Bubbles.hullFor(state, members[m]);
      if (hullPictures.get(ship) === picture && locals?.has(ship.receivedIntel)) continue;
      const local = ship.receivedIntel ||= {};
      registerPictureLocal(ship, local, picture);
      for (let k = 0; k < bubbleFields.length; k++) bindBubbleField(local, picture, bubbleFields[k]);
    }
  }
}
function receiveBubble(w, ship, report, { at = w.time, arrivedAt = at, availableAt = at } = {}) {
  const intel = ensure(ship), data = report.data, old = intel.contacts[data.id];
  if (report.kind === "contact") {
    if (intel.seen[report.id] && (!old || (old.stateEpoch ?? old.epoch) >= (data.stateEpoch ?? data.epoch))) return false;
    intel.seen[report.id] = true;
    const prior = data.observationId != null && old?.observationId === data.observationId ? old : null;
    touchContacts(intel);
    const received = { ...data, origin: data.origin || { observerId: report.originId, trackId: data.id },
      deliveredAt: prior?.deliveredAt ??
      (report.receiverLocal || report.originId === ship.id ? data.deliveredAt ?? availableAt : availableAt),
      provenance: prior?.provenance ?? data.provenance ?? { evidenceId: report.id, originId: report.originId,
        observedAt: report.observedAt, sentAt: report.sentAt, arrivedAt, availableAt } };
    delete received.sweptClear; // Negative evidence is local to the receiving picture.
    if (old?.lastOwnEchoAt > (received.lastOwnEchoAt ?? -Infinity)) received.lastOwnEchoAt = old.lastOwnEchoAt;
    if (old?.sweptClear && contactSupportAt(received) <= old.sweptClear.at)
      received.sweptClear = old.sweptClear;
    if (intel.tacticalSweeps?.[data.id] && contactSupportAt(received) > intel.tacticalSweeps[data.id].at)
      delete intel.tacticalSweeps[data.id];
    retainPassiveRays(w, intel, received, old, at);
    intel.contacts[data.id] = storedContact(received);
    let aliasesDirty = false;
    if (intel.contactAliases && Object.prototype.hasOwnProperty.call(intel.contactAliases, data.id)) {
      delete intel.contactAliases[data.id];
      aliasesDirty = true;
    }
    for (const id of data.mergedFrom || []) {
      if (id === data.id) continue;
      const retired = intel.contacts[id];
      if (retired) {
        rememberLastKnown(intel, retired, at, "merged", data.id);
        delete intel.contacts[id];
      }
      (intel.contactAliases ||= {})[id] = data.id;
      aliasesDirty = true;
    }
    if (aliasesDirty && intel.contactAliases)
      Bubbles.normalizeAliases(intel.contactAliases, new Set(Object.keys(intel.contacts)));
  } else {
    if (intel.seen[report.id]) return false;
    intel.seen[report.id] = true;
    const received = immutableRecord({ ...data, provenance: { evidenceId: report.id, originId: report.originId,
      observedAt: report.observedAt, sentAt: report.sentAt, arrivedAt, availableAt } });
    if (report.kind === "beacon") {
      if (surveyRayLive(at, received.receivedAt)) {
        const rays = intel.bearings, expiry = surveyRayExpiries.get(rays);
        if (expiry !== undefined && received.receivedAt < expiry) surveyRayExpiries.set(rays, received.receivedAt);
        editRecordList(rays, records => records.push(received));
      }
      intel.surveyDirty = true;
    }
    else if (report.kind === "operation") intel.operations[`${report.originId}:${data.bodyId}`] = received;
    else if (report.kind === "message") editRecordList(intel.messages, records => records.push(received));
    else if (report.kind === "capture-status") storeCaptureStatus(intel.captureStatus ||= {}, received);
    else if (report.kind === "friendly-threat") {
      const fix = (ship.receivedIntel.friendly ||= {})[report.originId] ||= { id: report.originId };
      fix.threat = data.threat; fix.threatProvenance = received.provenance;
    }
  }
  return true;
}
function storeCaptureStatus(rows, row) {
  const key = row.moduleId || `hull:${row.shipId}`, old = rows[key];
  if (!old || row.revision > old.revision) rows[key] = row;
}
function rememberLastKnown(intel, contact, at, reason, mergedInto) {
  const summary = { id: contact.id, kind: contact.kind, layer: contact.layer ?? 0,
    measurementEpoch: Combat.contactEvidenceEpoch(contact), retiredAt: at, reason,
    ...(mergedInto ? { mergedInto } : {}) };
  for (const key of ["x", "y", "vx", "vy", "epoch", "positionSigma", "velocitySigma", "bearing", "bearingSigma", "sweptClear"])
    if (contact[key] !== undefined) summary[key] = contact[key];
  if (intel.tacticalSweeps?.[contact.id]) {
    summary.sweptClear = intel.tacticalSweeps[contact.id];
    delete intel.tacticalSweeps[contact.id];
  }
  const history = intel.lastKnownContacts ||= [];
  immutableRecord(summary);
  editRecordList(history, records => {
    records.push(summary);
    if (records.length > 64) {
      records.shift();
      intel.lastKnownContactsOmitted = (intel.lastKnownContactsOmitted || 0) + 1;
    }
  });
}
function retireBubbleContacts(w, byId = shipByIdMap(w)) {
  for (const group of w.contactBubbles.groups) {
    const picture = group.picture;
    for (const [id, contact] of Object.entries(picture.contacts)) {
      if (!Combat.contactExpired(contact, w.time)) continue;
      if (group.members.some(i => {
        const ship = Bubbles.hullFor(w.contactBubbles, i);
        if (Combat.contactIsTarget(contact, ship.flight)) return true;
        for (const mission of Object.values(ship.systems || {}))
          if (Combat.contactIsTarget(contact, mission)) return true;
        return ship.inventory?.some(m => m.hp > 0 && Combat.contactIsTarget(contact, m.mission));
      })) continue;
      rememberLastKnown(picture, contact, w.time, "unsupported-hypothesis");
      delete picture.contacts[id];
      touchContacts(picture);
    }
  }
  for (const side of ["a", "b"]) {
    const contacts = w.intel[side].contacts;
    let retained = 0;
    for (const contact of contacts) {
      const ship = byId.get(contact.ownerId);
      const picture = ship && ensure(ship), target = picture?.contactAliases?.[contact.id];
      if (target || Combat.contactExpired(contact, w.time) && !picture?.contacts?.[contact.id]) continue;
      contacts[retained++] = contact;
    }
    contacts.length = retained;
  }
}
function markSweptContacts(w, coverageFor) {
  const bubbles = w.contactBubbles;
  for (const group of bubbles.groups) {
    const picture = group.picture, contacts = picture.contacts;
    for (const id in contacts) {
      const raw = contacts[id];
      if (raw.kind !== "track" || raw.mergedInto || raw.supersededBy ||
          !(w.time - contactSupportAt(raw) > 5)) continue;
      const old = picture.tacticalSweeps?.[id] ?? raw.sweptClear;
      if (old && w.time - old.at < 5) continue;
      const position = playerContactState(raw, w.time);
      let mark;
      for (const index of group.members) {
        const ship = Bubbles.hullFor(bubbles, index);
        if (!Bubbles.live(ship) || (ship.layer ?? 0) !== (raw.layer ?? 0)) continue;
        const evidence = coverageFor(w, ship, raw, position, contacts, old?.at);
        if (evidence && (!mark || mark.coverage === "center" && evidence.coverage === "region")) mark = evidence;
        if (mark?.coverage === "region") break;
      }
      if (!mark) continue;
      if (borrowedPicture(picture)?.native.has(raw)) {
        (picture.tacticalSweeps ||= Object.create(null))[id] = immutableRecord(mark);
      } else {
        const writable = writableContact(picture, raw);
        writable.sweptClear = immutableRecord(mark);
        storeContact(picture, writable);
      }
    }
  }
}
function transmitBubble(w, S, source, kind, data, recipients, { at = w.time } = {}) {
  if (kind === "friendly") return;
  settleBubbles(w);
  const index = w.contactBubbles.ids.indexOf(source.id);
  w.contactBubbles.sequences[index] = Math.max(w.contactBubbles.sequences[index],
    source.receiverIdentityCounters?.observations || 0);
  const id = data.observationId ?? (kind === "contact" ? reportIdentity(w, source, data) :
    (data.observationId = Bubbles.observationId(w.contactBubbles, source.id, shipSide(w))));
  const report = { id, kind, originId: source.id, observedAt: observationEpoch(data) ?? data.receivedAt ?? at,
    sentAt: at, data };
  receiveBubble(w, source, report, { at });
  const state = w.fleetRadio ||= { pending: [], published: {} };
  const instant = w.signalPropagation === "instant-v1";
  for (const destination of Bubbles.destinations(w.contactBubbles, w.ships, source, at, instant ? Infinity : S.RULES.lightSpeed)) {
    if (recipients && !Bubbles.groupFor(w.contactBubbles, destination.receiverId).members
      .some(i => recipients.includes(w.contactBubbles.ids[i]))) continue;
    if (instant) receiveBubble(w, w.ships.find(h => h.id === destination.receiverId), { ...report, ...destination }, { arrivedAt: at, availableAt: at });
    else state.pending.push({ ...report, ...destination });
  }
}
function sameAddressedBubble(w, originId, receiverId) {
  const table = w.contactBubbles;
  const origin = table && Bubbles.groupFor(table, originId);
  return !!origin && origin === Bubbles.groupFor(table, receiverId);
}
function addressedPeers(origin, recipient) {
  const picture = origin && hullPictures.get(origin);
  return !!picture && picture === hullPictures.get(recipient);
}
function sendAddressed(w, intent, readyAt) {
  if (!sameAddressedBubble(w, intent.issuer, intent.recipient)) return false;
  const radio = w.fleetRadio ||= { pending: [], published: {} };
  (radio.addressed ||= []).push({ intent, readyAt });
  return true;
}
function deliverAddressed(w, at, receive) {
  const pending = w.fleetRadio?.addressed;
  if (!pending?.length) return;
  let retained = 0;
  for (const row of pending) {
    const { intent, readyAt } = row;
    if (intent.expiresAt <= at) continue;
    if (readyAt > at) pending[retained++] = row;
    else if (sameAddressedBubble(w, intent.issuer, intent.recipient)) receive(intent, readyAt);
  }
  pending.length = retained;
}
const encoding = { scope: "fleet-module-process-total", stringifyCalls: 0, parseCalls: 0, encodedBytes: 0, digests: 0 };
const clone = value => Combat.copyPublication(value);
const recordLists = new WeakMap(), recordListVersions = new WeakMap(), surveyViews = new WeakMap(),
  snapshotRecords = new WeakSet();
const surveyContainers = new Set(["anchored", "mobile", "bodyEvidence", "localSites", "securedSites"]);
function cargoOrigin(fix, receiverId, id) {
  if (!fix) return;
  return fix.cargoOrigin ?? (Number.isSafeInteger(fix.observationId) ? fix.observationId : null) ??
    (fix.origin ? originKey(fix.origin) : null) ??
    originKey({ observerId: fix.ownerId ?? receiverId, trackId: id ?? fix.id ?? "legacy" });
}
const isSnapshotRecord = value => snapshotRecords.has(value);
function immutableRecord(value) {
  if (value && typeof value === "object" && !snapshotRecords.has(value)) {
    for (const child of Object.values(value)) immutableRecord(child);
    Object.freeze(value); snapshotRecords.add(value);
  }
  return value;
}
const emptySurvey = immutableRecord({}), emptyRecordList = immutableRecord([]);
// Delivered contact records are owned frozen values replaced on update: sender containers stay
// private and mutable, already-frozen evidence children are shared. Non-plain values stay unfrozen.
function ownedValue(value) {
  if (!value || typeof value !== "object" || snapshotRecords.has(value)) return value;
  const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
  if (prototype !== (array ? Array.prototype : Object.prototype) && prototype !== null) throw ownedValue;
  if (array) return value.map(ownedValue);
  const result = {};
  for (const key of Object.keys(value)) {
    if (key === "__proto__") throw ownedValue;
    result[key] = ownedValue(value[key]);
  }
  return result;
}
function storedContact(record) {
  if (record.sweptClear && contactSupportAt(record) > record.sweptClear.at) {
    const { sweptClear, ...refreshed } = record;
    record = refreshed;
  }
  try { return immutableRecord(ownedValue(record)); } catch (error) { if (error === ownedValue) return record; throw error; }
}
// Writers holding a stored contact replace it in its picture with a private copy before editing.
function writableContact(picture, contact) {
  if (!snapshotRecords.has(contact)) return contact;
  const copy = { ...contact };
  if (picture?.contacts?.[contact.id] === contact) picture.contacts[contact.id] = copy;
  return copy;
}
// ...and store the finished edit back as an owned frozen record.
function storeContact(picture, contact) {
  if (contact && !snapshotRecords.has(contact) && picture?.contacts?.[contact.id] === contact) {
    picture.contacts[contact.id] = storedContact(contact);
    touchContacts(picture);
  }
}
function setContact(picture, id, contact) {
  if (!picture) return;
  (picture.contacts ||= {})[id] = storedContact(contact);
  touchContacts(picture);
}
function deleteContact(picture, id) {
  if (!picture?.contacts || !Object.hasOwn(picture.contacts, id)) return;
  delete picture.contacts[id];
  if (picture.tacticalSweeps) delete picture.tacticalSweeps[id];
  touchContacts(picture);
}
function setAlias(picture, fromId, toId) {
  if (!picture) return;
  const aliases = (picture.contactAliases ||= {});
  if (toId === undefined) delete aliases[fromId];
  else aliases[fromId] = toId;
  touchContacts(picture);
}
const passiveDirty = new WeakSet(), passiveTrustDirty = new WeakSet(), passiveTrustWorlds = new WeakSet();
function passiveTrustChanged(w, source) {
  if (w.mode === "tactical") return; // The paused native runner applies its own order revision.
  for (const ship of w.ships) if (ship.side === source.side && ship.alive) {
    const picture = ensure(ship);
    if (passiveTrustDirty.has(picture) || !Object.values(picture.contacts).some(q =>
      q._passiveRays && (q.sourceId ?? q.observerId) === source.id || q._crossFix?.sourceIds?.includes(source.id))) continue;
    passiveTrustDirty.add(picture);
    passiveDirty.add(picture);
    passiveTrustWorlds.add(w);
  }
}
function retainPassiveRays(w, picture, data, previous, at) {
  if (w.mode === "tactical" || data.kind !== "bearing" || data.channel !== "scout" || data._crossFix) return;
  const ray = { ...measurement(data.measurement || data), kind: "bearing", channel: "scout",
    bearing: data.bearing, spectrum: data.spectrum, deliveredAt: data.deliveredAt ?? at,
    angularResolution: data.angularResolution, angularSpread: data.angularSpread, layer: data.layer };
  data._passiveRays = Combat.appendPassiveRay(previous?._passiveRays || data._passiveRays || [], ray, at);
  passiveDirty.add(picture);
}
function publishPassivePictures(w, S, trustOnly = false) {
  if (w.mode === "tactical" || (trustOnly && !passiveTrustWorlds.has(w))) return;
  passiveTrustWorlds.delete(w);
  let config, byId;
  for (const ship of w.ships) {
    const picture = hullPictures.get(ship) || ship.receivedIntel;
    if (!ship.alive || !picture || !passiveDirty.has(picture) || (trustOnly && !passiveTrustDirty.has(picture))) continue;
    passiveDirty.delete(picture);
    const force = passiveTrustDirty.delete(picture);
    const contacts = Object.values(picture.contacts).filter(q => q._passiveRays || q._crossFix)
      .map(q => writableContact(picture, q));
    const obs = { contacts };
    config ||= { ...S.SENSOR, rulesVersion: w.rulesVersion, signalPropagation: w.signalPropagation };
    Combat.publishPassiveFixes(obs, ship, w.time, config, {
      cacheOwner: picture, changed() { touchContacts(picture); },
      excluded(receiver, id) {
        const source = (byId ||= shipByIdMap(w)).get(id);
        if (source?.side === receiver.side) return !!source.systems?.sensor?.excludeFromFusion;
      },
      newContact() {
        return Combat.allocateContactId(ship.id,
          ship.receiverIdentityCounters ||= { contacts: 0, observations: 0, scans: 0 });
      },
    }, force);
    for (const q of contacts) {
      if (picture.contacts[q.id] === q) storeContact(picture, q);
      else setContact(picture, q.id, q);
    }
  }
}
function sensorHealth(ship, at, receiver = ship) {
  const picture = receiverPicture(receiver);
  const contacts = (picture && borrowedPicture(picture)?.owner.contacts) ?? Object.values(picture?.contacts || {});
  return Combat.sensorHealth(contacts, ship.id, at, !!ship.systems?.sensor?.excludeFromFusion);
}
function passiveVisible(ship, q) {
  return !q._fusionExcluded || (q.sourceId ?? q.observerId) === ship.id;
}
function observationContacts(ship, contacts, at, copies) {
  if (!copies) return Object.fromEntries(Object.entries(contacts)
    .filter(([, q]) => !q.supersededBy && passiveVisible(ship, q)).map(([id, q]) => [id, playerContact(q, at)]));
  let shared = copies.get(contacts);
  if (!shared) {
    shared = clone(Object.fromEntries(Object.entries(contacts).filter(([, q]) => !q.supersededBy && !q._fusionExcluded)
      .map(([id, q]) => [id, playerContact(deliveredContact(ship, q), at)])));
    copies.set(contacts, shared);
  }
  let own = shared;
  if (ship.systems.sensor?.excludeFromFusion) for (const [id, q] of Object.entries(contacts)) {
    if (!q._fusionExcluded || q.supersededBy || !passiveVisible(ship, q)) continue;
    if (own === shared) own = { ...shared };
    own[id] = playerContact(deliveredContact(ship, q), at);
  }
  return own;
}
function editRecordList(records, edit) {
  try { return edit(records); }
  finally { recordListVersions.set(records, (recordListVersions.get(records) || 0) + 1); }
}
function recordList(records) {
  if (!records) return emptyRecordList;
  const version = recordListVersions.get(records) || 0;
  let cached = recordLists.get(records);
  if (!cached || cached.version !== version) {
    cached = { version, view: immutableRecord(records.map(recordView)) };
    recordLists.set(records, cached);
  }
  return cached.view;
}
function recordView(record) {
  return immutableRecord(record);
}
function surveyView(survey) {
  if (!survey) return emptySurvey;
  // Estimator containers remain private; publications share their immutable evidence children.
  const signature = [];
  for (const key of Object.keys(survey)) {
    signature.push(key);
    const value = survey[key];
    if (surveyContainers.has(key) && value) {
      for (const field of Object.keys(value)) if (key !== "mobile" || field !== "originals")
        signature.push(field, value[field]);
    } else signature.push(value);
  }
  let cached = surveyViews.get(survey);
  if (!cached || signature.length !== cached.signature.length ||
      signature.some((value, i) => value !== cached.signature[i])) {
    const view = {};
    for (const key of Object.keys(survey)) {
      const value = survey[key];
      view[key] = surveyContainers.has(key) && value ?
        Object.fromEntries(Object.keys(value).filter(field => key !== "mobile" || field !== "originals")
          .map(field => [field, value[field]])) : value;
    }
    cached = { signature, view: immutableRecord(view) };
    surveyViews.set(survey, cached);
  }
  return cached.view;
}
function assignFriendlyFix(fix, source, at, ended) {
  fix.id = source.id; fix.layer = source.layer ?? 0;
  fix.x = source.x; fix.y = source.y; fix.vx = source.vx; fix.vy = source.vy;
  fix.radius = source.radius;
  fix.epoch = at; fix.accelerationBound = 0; fix.ended = ended;
  return fix;
}
const endedHull = hull => hull.alive === false || Array.isArray(hull.inventory) && !hull.inventory.some(module => module.hp > 0);
function friendlyFrame(w, receiver, at = w.time) {
  const known = new Map(Object.values(receiver.receivedIntel?.friendly || {}).map(fix => [fix.id, fix]));
  for (const ally of w.ships) if (ally.side === receiver.side) {
    const previous = known.get(ally.id);
    const delivered = previous?.threat ? { threat: { ...previous.threat },
      ...(previous.threatProvenance ? { threatProvenance: { ...previous.threatProvenance } } : {}) } : {};
    known.set(ally.id, assignFriendlyFix(delivered, ally, at, endedHull(ally)));
  }
  return [...known.values()];
}
function refreshFriendlies(w, { at = w.time, receiver } = {}) {
  settleBubbles(w);
  for (const ship of receiver ? [receiver] : w.ships) {
    if (endedHull(ship)) continue;
    const friendly = ship.receivedIntel?.friendly || (ensure(ship), ship.receivedIntel.friendly ||= {});
    for (const ally of w.ships) if (ally.side === ship.side)
      assignFriendlyFix(friendly[ally.id] ||= {}, ally, at, endedHull(ally));
  }
}
function observationRecord(ship, id) {
  for (const c of Object.values(ensure(ship).contacts))
    if (c.observationId === id) return { measurement: c.measurement, provenance: c.provenance };
}
const contactFields = ["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "receivedAt", "deliveredAt",
  "positionSigma", "velocitySigma", "covariance", "confidence", "bearing", "bearingSigma",
  "observations", "sourceId", "sensorSourceId", "channel", "receiverX", "receiverY", "exposureId", "scanId", "activity",
  "stateEpoch", "measurementEpoch", "measurementRangeEstimateKm", "lastOwnEchoAt", "observationId", "evidenceIds", "evidenceIdsOmitted", "originReceiverId",
  "origin", "cargoOrigin", "aliases", "estimateReceiverId", "relayPath", "relayHops", "relayPathOmitted", "supersededBy",
  "mergedFrom", "lastMerge", "mergedInto", "retiredAt", "resolvedWith", "angularResolution", "angularSpread"];
// Rules v18 received band evidence (absent on v17 contacts).
contactFields.push("spectrum", "bands", "sweptClear");
const reviewContactFields = ["id", "kind", "epoch", "measurementEpoch", "deliveredAt", "layer", "x", "y",
  "vx", "vy", "positionSigma", "velocitySigma", "bearing", "bearingSigma",
  "origin", "supersededBy", "mergedInto", "mergedFrom", "bands"];
reviewContactFields.push("crossFix", "sweptClear");
const measurementFields = ["v", "observationId", "epoch", "receivedAt", "deliveredAt", "acceptedAt",
  "exposureAt", "sentAt", "transmitAt", "sourceId", "sensorSourceId", "originReceiverId", "sensorModuleIds",
  "exposureId", "scanId", "numericLayout", "noisePolicy", "sourcePhase", "phase", "topology", "sourceRevision",
  "receiverX", "receiverY", "bearingSigma", "measuredPower", "measuredSNR", "measuredNoise", "measurementRangeEstimateKm"];
const copyContact = value => value;
function contactField(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value === 0 ? 0 : value : null;
  return value;
}
function measurement(data) {
  const result = {};
  for (const key of measurementFields) if (data[key] !== undefined) result[key] = contactField(data[key]);
  return result;
}
function contact(c) {
  const result = {};
  for (const key of contactFields) if (c[key] !== undefined) result[key] = contactField(c[key]);
  if (c.measurement) result.measurement = measurement(c.measurement);
  return result;
}
function planningContact(c) {
  const out = contact(c), accepted = c.measurement ?? c._measurement;
  for (const key of ["ownerId", "receiverId", "observerId", "sensorModuleIds", "measuredPower", "measuredSNR", "measuredNoise",
    "crossFix", "shieldEvidence", "provenance", "observedExtent", "evidenceAge", "reportAge", "stale", "status",
    "accelerationBound", "anchorEpoch", "bearingRate", "_estimateBase"])
    if (c[key] !== undefined) out[key] = c[key];
  if (accepted) out.measurement = measurement(accepted);
  return out;
}
function ensure(ship) {
  const picture = hullPictures.get(ship);
  if (picture) return picture;
  // Planning projections retain only friendly navigation; complete missing containers without inventing evidence.
  const intel = ship.receivedIntel ||= {};
  intel.contacts ||= {}; intel.bearings ||= []; intel.operations ||= {}; intel.messages ||= [];
  intel.friendly ||= {}; intel.seen ||= {};
  return intel;
}
function originKey(origin) {
  return `${origin.observerId}\n${origin.trackId}`;
}
function reportIdentity(w, source, data, kind = "contact") {
  if (Number.isSafeInteger(data.observationId)) return data.observationId;
  const table = w.contactBubbles ||= Bubbles.create();
  const origins = table.ids;
  let index = origins.indexOf(source.id);
  if (index < 0) { index = origins.length; origins.push(source.id); }
  const counters = source.receiverIdentityCounters ||= { contacts: 0, observations: 0, scans: 0 };
  const sequence = source.fleetObservationSequence = Math.max(source.fleetObservationSequence || 0,
    counters.observations, table.sequences?.[index] || 0) + 1;
  counters.observations = sequence;
  if (table.sequences) table.sequences[index] = sequence;
  // Contact measurements use the native domain in both integrators; independent
  // SYSTEM radio traffic occupies the other slot and cannot collide with it.
  const id = Bubbles.originWord(table, index, shipSide(w)) * 4294967296 + 2 * sequence + (kind === "contact" ? 0 : 1);
  data.observationId = id;
  return id;
}
function observationEpoch(data) {
  return data.measurementEpoch ?? data.measurement?.epoch ?? data._measurement?.epoch ?? data.provenance?.observedAt ?? data.epoch;
}
const experimentContactCap = 16;
function noteExperimentMeasurement(ship, data, at) {
  if (!development.metrics) return;
  const origin = data.measurement?.sourceId ?? data.sensorSourceId ?? data.origin?.observerId ?? data.sourceId;
  if (origin !== ship.id) return;
  const intel = ship.receivedIntel, facts = intel.experimentFacts ||= {};
  const ranged = data.kind === "track" && [data.x, data.y].every(Number.isFinite);
  const byContact = facts.contacts ||= {};
  let row = byContact[data.id];
  if (facts.firstDetection && (!ranged || facts.firstRangedFix) &&
      (row ? !ranged || row.firstRangedFix : facts.contactCapReachedAt !== undefined)) return;
  const observedAt = observationEpoch(data);
  if (!Number.isFinite(observedAt) || observedAt > at) return;
  const sameEpoch = (data.stateEpoch ?? data.epoch) === observedAt;
  const measuredRange = data.measurementRangeEstimateKm;
  const range = ranged && Number.isFinite(measuredRange) ? measuredRange :
    ranged && sameEpoch && [data.receiverX, data.receiverY].every(Number.isFinite) ?
      Math.hypot(data.x - data.receiverX, data.y - data.receiverY) : null;
  const fact = { observedAt, deliveredAt: data.deliveredAt ?? at, firstRecordedAt: at, contactId: data.id,
    observationId: data.observationId ?? null, kind: data.kind, estimatedRangeKm: range,
    positionSigmaKm: ranged ? data.positionSigma ?? null : null,
    rangeBasis: range === null ? "unknown; no same-epoch own ranged measurement" : "own received estimate at original observation epoch" };
  facts.firstDetection ||= fact;
  if (ranged) facts.firstRangedFix ||= { ...fact };
  if (!row) {
    // Bounded latch: later new local IDs are not recorded once the cap is reached; the cap epoch says so.
    if (Object.keys(byContact).length >= experimentContactCap) { facts.contactCapReachedAt ??= at; return; }
    row = byContact[data.id] = {};
  }
  const compact = { observedAt, estimatedRangeKm: range, positionSigmaKm: fact.positionSigmaKm, kind: data.kind };
  row.firstDetection ||= compact;
  if (ranged) row.firstRangedFix ||= { ...compact };
}
function currentContact(data, at) {
  const epoch = observationEpoch(data), age = Number.isFinite(epoch) ? Math.max(0, at - epoch) : null;
  return { ...data, evidenceAge: age, stale: age === null || age > 180,
    status: age === null || age > 180 ? "stale" : "current" };
}
const playerContactFields = ["id", "kind", "ownerId", "layer", "x", "y", "vx", "vy", "epoch",
  "positionSigma", "velocitySigma", "covariance", "bearing", "bearingSigma", "receiverX", "receiverY",
  "observations", "sourceId", "sensorSourceId", "activity", "measurementRangeEstimateKm",
  "observationId", "origin", "estimateReceiverId", "receivedAt", "deliveredAt", "bands",
  "crossFix", "shieldEvidence", "provenance", "mergedInto", "supersededBy", "retiredAt",
  "measuredPower", "measuredSNR", "measuredNoise", "relayHops", "relayPathOmitted", "lastMerge"];
function playerContactState(contact, at, scratch) {
  if (!Number.isFinite(at) || contact.kind !== "track" || !contact.covariance || at <= contact.epoch) return contact;
  return scratch ? Combat.propagateTrackInto(contact, at, scratch,
    Parameters.mu, Parameters.assumedAcceleration, Parameters.trackerMode) :
    Combat.propagateTrack(contact, at, Parameters.mu, Parameters.assumedAcceleration, Parameters.trackerMode);
}
function playerContact(contact, at) {
  const state = playerContactState(contact, at);
  const result = {};
  for (const key of playerContactFields) result[key] = state[key] ?? null;
  if (contact._fusionExcluded || contact.receiverLocal === true) result.receiverLocal = true;
  if (contact.suspect === true) result.suspect = true;
  if (contact.sweptClear) result.sweptClear = contact.sweptClear;
  if (contact.kind === "bearing")
    for (const key of ["x", "y", "vx", "vy", "positionSigma", "velocitySigma", "covariance"]) result[key] = null;
  const measurement = contact.measurement || contact._measurement;
  for (const key of ["receiverX", "receiverY", "bearingSigma", "measuredPower", "measuredSNR",
    "measuredNoise", "measurementRangeEstimateKm"])
    if (measurement?.[key] !== undefined) result[key] = measurement[key];
  result.measurementEpoch = observationEpoch(contact) ?? null;
  result.stateEpoch = state.epoch ?? null;
  result.sensorSourceId = contact.sensorSourceId ?? contact.sourceId ?? contact.ownerId ?? null;
  result.aliases = contact.aliases || contact.mergedFrom || [];
  result.mergedFrom = contact.mergedFrom || [];
  result.resolvedWith = contact.resolvedWith || [];
  result.sensorModuleIds = contact.sensorModuleIds || measurement?.sensorModuleIds || [];
  result.relayPath = contact.relayPath || [];
  result.channel = contact.channel ?? (contact.kind === "track" ? "targeter" : "scout");
  // Contact-level sensor metadata cannot establish which modules made this measurement.
  result.measurement = measurement ? Object.fromEntries(
    ["observationId", "epoch", "receivedAt", "deliveredAt", "originReceiverId", "sensorModuleIds"]
      .map(key => [key, measurement[key] ?? null])) : null;
  result.evidenceIds = contact.evidenceIds || (contact._evidence || []).slice(-32).map(m => m.observationId);
  result.evidenceIdsOmitted = contact.evidenceIdsOmitted ??
    Math.max(0, (contact.observations || 0) - result.evidenceIds.length);
  const now = Number.isFinite(at) ? at : contact.stateEpoch ?? contact.epoch;
  const age = Number.isFinite(now) && Number.isFinite(result.measurementEpoch) ? Math.max(0, now - result.measurementEpoch) : null;
  result.evidenceAge = age;
  result.reportAge = Number.isFinite(at) && Number.isFinite(contact.receivedAt) ? at - contact.receivedAt : null;
  result.stale = age === null || age > 180;
  result.status = result.stale ? "stale" : "current";
  return result;
}
function resolveContactId(ship, id) {
  const aliases = ship?.receivedIntel?.contactAliases || {}, visited = new Set();
  if (aliases[id] === null) return null;
  while (aliases[id] && !visited.has(id)) { visited.add(id); id = aliases[id]; }
  return aliases[id] === null ? null : id;
}
function receive(w, ship, report, { at = w.time, arrivedAt = at, availableAt = at } = {}) {
  if (Number.isSafeInteger(report.data.observationId) && report.id !== report.data.observationId)
    report = { ...report, id: report.data.observationId };
  settleBubbles(w);
  return receiveBubble(w, ship, report, { at, arrivedAt, availableAt });
}
function transmit(w, S, source, kind, data, recipients, context) {
  return transmitBubble(w, S, source, kind, data, recipients, context);
}
function sensorReport(w, S, report, processedContact, context = {}) {
  const id = report.data.observerId || report.data.ownerId;
  const source = w.ships.find(s => s.id === id && s.alive);
  if (!source) return;
  const data = report.type === "contact" ? processedContact : report.data;
  transmit(w, S, source, report.type, data, undefined, context);
  if (report.type === "contact") processedContact.observationId = data.observationId;
}
function pruneSurveyBearings(received, at) {
  const rays = received?.bearings;
  if (rays?.length && !surveyRayLive(at, surveyRayExpiries.get(rays) ?? -Infinity)) {
    let first = Infinity;
    const retained = [];
    for (const ray of rays) if (surveyRayLive(at, ray.receivedAt)) {
      retained.push(ray);
      first = Math.min(first, ray.receivedAt);
    }
    if (retained.length !== rays.length) received.bearings = retained;
    surveyRayExpiries.set(received.bearings, first);
  }
}
function trimSurveyBearings(w) {
  for (const hull of w.ships) pruneSurveyBearings(hullPictures.get(hull) ?? hull.receivedIntel, w.time);
}
function surveyReceiverAt(w, S, ship, at) {
  if (!Number.isFinite(at)) throw new Error("Receiver fusion requires a finite absolute epoch.");
  const received = ensure(ship);
  pruneSurveyBearings(received, at);
  // Expiry retires raw evidence, not published last-known fixes. Preserve the
  // fusion cadence: the next delivered/merged survey reassesses its live evidence.
  if (!received.surveyDirty) return false;
  const previous = received.survey;
  const intel = { nextId: 1, ...(received.survey || {}),
    bearings: received.bearings, contacts: [] };
  S.triangulate(w, ship.side, { at, intel, ships: [], announce: false });
  const { bearings, contacts, ...survey } = intel;
  received.survey = survey; received.surveyDirty = false;
  // Old bound roots retain their scalar facets but follow their bubble's estimator replacements.
  for (const hull of w.ships) {
    if (ensure(hull) !== received) continue;
    const local = hull.receivedIntel, old = local?.survey;
    if (!old || old === received.survey) continue;
    let next;
    for (const key of surveyContainers)
      if (old[key] && old[key] === previous?.[key]) (next ||= { ...old })[key] = survey[key];
    if (next) local.survey = next;
  }
  return true;
}
function receiveAndFuse(w, S, ship, report, context = {}) {
  const fresh = receive(w, ship, report, context);
  return fresh;
}
function advance(w, S, frame, dt = 0, sweepCoverage) {
  refreshFriendlies(w);
  return advanceBubbles(w, S, frame, dt, sweepCoverage);
}
function advanceBubbles(w, S, frame, dt, sweepCoverage) {
  const settlement = frame && Combat.frameSettlement(frame);
  if (settlement) {
    adoptTacticalPictures(w, frame, settlement);
    frame = null;
  }
  const byId = shipByIdMap(w);
  const source = settlement ? null : frame || (w.mode === "tactical" ? null : w.tacticalFrame);
  for (const c of source ? Combat.sharedFrameContacts(source) : []) {
    const ship = byId.get(c.ownerId);
    if (!ship || !Bubbles.live(ship)) continue;
    const data = S.frameContactClock(source, c, w.engagement?.originTime || 0);
    receiveBubble(w, ship, { id: data.observationId, kind: "contact", data, originId: data.sourceId, receiverLocal: true,
      observedAt: data.measurementEpoch ?? data.epoch, sentAt: data.deliveredAt });
  }
  const radio = w.fleetRadio ||= { pending: [], published: {} }, retained = [];
  for (const report of radio.pending) {
    const hull = byId.get(report.receiverId);
    if (!hull || !Bubbles.live(hull)) continue;
    if (report.deliveredAt > w.time) retained.push(report);
    else receiveBubble(w, hull, report, { arrivedAt: report.deliveredAt, availableAt: report.deliveredAt });
  }
  radio.pending = retained;
  publishPassivePictures(w, S);
  retireBubbleContacts(w, byId);
  if (sweepCoverage && Math.floor(w.time * 2 + 1e-8) > Math.floor((w.time - dt) * 2 + 1e-8))
    markSweptContacts(w, sweepCoverage);
  surveyBubbles(w, S, byId);
}
function surveyBubbles(w, S, byId = shipByIdMap(w)) {
  for (const group of w.contactBubbles.groups) {
    const ship = byId.get(w.contactBubbles.ids[group.members[0]]);
    if (ship) surveyReceiverAt(w, S, ship, w.time);
  }
}
function adoptTacticalPictures(w, frame, settlement) {
  const prior = tacticalImports.get(w);
  if (prior?.frame === frame && prior.at === w.time) return;
  settleBubbles(w);
  const ships = new Map(w.ships.map(ship => [ship.id, ship])), imported = new Set();
  for (const owner of settlement.owners) {
    const ship = ships.get(owner.id);
    if (!ship || !Bubbles.live(ship)) continue;
    const picture = ensure(ship);
    if (imported.has(picture)) continue;
    imported.add(picture);
    if (owner.contacts.length) touchContacts(picture);
    const native = new Set();
    let aliasesDirty = false;
    for (const q of owner.contacts) {
      if (q.mergedInto) continue;
      native.add(q);
      const mark = picture.tacticalSweeps?.[q.id] ?? picture.contacts[q.id]?.sweptClear;
      if (mark && contactSupportAt(q) <= mark.at) {
        (picture.tacticalSweeps ||= Object.create(null))[q.id] = mark;
      } else if (picture.tacticalSweeps?.[q.id]) delete picture.tacticalSweeps[q.id];
      picture.contacts[q.id] = q;
      if (picture.contactAliases && Object.prototype.hasOwnProperty.call(picture.contactAliases, q.id)) {
        delete picture.contactAliases[q.id];
        aliasesDirty = true;
      }
      if (q.observationId != null) picture.seen[q.observationId] = true;
      for (const id of q.mergedFrom || []) if (id !== q.id) {
        const old = picture.contacts[id];
        if (old) {
          rememberLastKnown(picture, old, w.time, "merged", q.id);
          delete picture.contacts[id];
        }
        (picture.contactAliases ||= {})[id] = q.id;
        aliasesDirty = true;
      }
    }
    if (aliasesDirty && picture.contactAliases)
      Bubbles.normalizeAliases(picture.contactAliases, new Set(Object.keys(picture.contacts)));
    // Validation worlds' pictures share this contacts container, so they read the same projections.
    const prior = tacticalPictures.get(picture);
    if (prior) tacticalPictures.delete(prior.contacts);
    const borrowed = { frame, settlement, native, owner, projected: new WeakMap(), contacts: picture.contacts };
    tacticalPictures.set(picture, borrowed).set(picture.contacts, borrowed);
  }
  tacticalImports.set(w, { frame, at: w.time });
}
function borrowedPicture(picture) {
  return tacticalPictures.get(picture) || tacticalPictures.get(picture.contacts);
}
const sweepPublications = new WeakMap();
function sweepPublication(picture, q) {
  const contact = publishedContact(picture, q), sweptClear = picture.tacticalSweeps?.[q.id];
  if (!sweptClear) return contact;
  let published = sweepPublications.get(contact);
  if (published?.sweptClear !== sweptClear) {
    published = { ...contact, sweptClear };
    sweepPublications.set(contact, published);
  }
  return published;
}
function publishedContact(picture, q) {
  const borrowed = borrowedPicture(picture);
  if (!borrowed || !borrowed.native.has(q) && !q._measurement) return q;
  let projection = borrowed.projected.get(q);
  if (!projection) {
    projection = borrowed.settlement.project(q, borrowed.owner.id);
    borrowed.projected.set(q, projection);
  }
  return projection;
}
function deliveredContact(ship, q) {
  return sweepPublication(ensure(ship), q);
}
function receiverContacts(ship) {
  const picture = ensure(ship);
  return Object.values(picture.contacts).filter(q=>!q.supersededBy&&!q.mergedInto&&passiveVisible(ship, q))
    .map(q=>publishedContact(picture,q));
}
function publishTacticalPictures(w, frame) {
  const settlement = frame && Combat.frameSettlement(frame);
  const visited = new Set();
  for (const ship of w.ships) {
    const picture = ensure(ship);
    if (visited.has(picture)) continue;
    visited.add(picture);
    const borrowed = borrowedPicture(picture);
    if (!borrowed && !settlement && !picture.tacticalSweeps) continue;
    for (const [id, q] of Object.entries(picture.contacts)) {
      const contact = publishedContact(picture, q);
      const projected = contact === q && q._measurement && settlement ? settlement.project(q, ship.id) : contact;
      const sweptClear = picture.tacticalSweeps?.[id] ?? q.sweptClear;
      if (projected === q && !q._measurement && isSnapshotRecord(q) && sweptClear === q.sweptClear) continue;
      picture.contacts[id] = immutableRecord(Combat.copyPublication({ ...projected,
        ...Combat.contactEstimator(q), _estimateBase: Combat.retainContactEstimate(projected),
        ...(sweptClear && contactSupportAt(projected) <= sweptClear.at && { sweptClear })
      }, isSnapshotRecord));
    }
    delete picture.tacticalSweeps;
    if (borrowed) tacticalPictures.delete(borrowed.contacts);
    tacticalPictures.delete(picture);
  }
  tacticalImports.delete(w);
}
// A published contact is one frozen record per stored record or settlement projection, shared by
// every snapshot of every bubble member. Settlement projections are fresh point-in-time objects per
// (frame, receiver, contact) and stored records are frozen, so neither changes after first use.
// Live native or unfrozen (legacy or freshly decoded) stored contacts are mutable and are copied
// per snapshot instead; every advance stores them frozen.
const publishedRecords = new WeakMap(), publishedLists = new WeakMap();
function publishedRecord(contact) {
  let published = publishedRecords.get(contact);
  if (!published) {
    published = Combat.copyPublication(playerContact(contact), isSnapshotRecord);
    if (Object.hasOwn(published, "_numericEvidenceIds")) {
      if (Object.isFrozen(published)) { const { _numericEvidenceIds, ...rest } = published; published = rest; }
      else delete published._numericEvidenceIds;
    }
    publishedRecords.set(contact, published = immutableRecord(published));
  }
  return published;
}
function publishedContacts(intel) {
  const borrowed = !!borrowedPicture(intel), stored = Object.values(intel.contacts || {}), entries = [];
  let shared = true;
  for (const q of stored) {
    const contact = sweepPublication(intel, q);
    if (borrowed && contact !== q || snapshotRecords.has(q)) entries.push(publishedRecord(contact));
    else {
      shared = false;
      const copy = clone(playerContact(contact));
      delete copy._numericEvidenceIds;
      entries.push(copy);
    }
  }
  if (!shared) return entries.filter(contact => !contact.supersededBy);
  const cached = publishedLists.get(intel);
  if (cached && cached.entries.length === entries.length && cached.entries.every((entry, i) => entry === entries[i]))
    return cached.view;
  const view = Object.freeze(entries.filter(contact => !contact.supersededBy));
  publishedLists.set(intel, { entries, view });
  return view;
}
function snapshot(ship, { reviewOnly = false, includeFriendly = true, at } = {}) {
  const intel = hullPictures.get(ship) || ship.receivedIntel;
  const result = intel ? reviewOnly ? { contacts: reviewContacts(intel), messages: recordList(intel.messages) } :
    { contacts: publishedContacts(intel), bearings: recordList(intel.bearings),
    operations: Object.values(intel.operations || {}).map(recordView), messages: recordList(intel.messages),
    friendly: includeFriendly ? clone(Object.values(ship.receivedIntel?.friendly || {})) : [],
    survey: surveyView(intel.survey), ...(intel.experimentFacts ? { experimentFacts: clone(intel.experimentFacts) } : {}),
    bearingHistoryLimitPerChannel: 1024 } :
    { contacts: [], bearings: [], operations: [], messages: [], friendly: [] };
  if (!reviewOnly && intel?.captureStatus) result.captureStatus = Object.values(intel.captureStatus).map(recordView);
  if (intel && Object.values(intel.contacts || {}).some(q => q._fusionExcluded && !passiveVisible(ship, q))) {
    result.contacts = result.contacts.filter(q => {
      const source = intel.contacts[q.id];
      return !source || passiveVisible(ship, source);
    });
  }
  if (Number.isFinite(at)) result.contacts = result.contacts.map(contact => playerContact(contact, at));
  if (!reviewOnly && intel?.retiredContacts) {
    result.retiredContacts = clone(Object.fromEntries(Object.entries(intel.retiredContacts)
      .map(([id, c]) => [id, playerContact(c, at)])));
  }
  if (!reviewOnly && (intel?.retiredContacts || Object.keys(intel?.contactAliases || {}).length))
    result.contactAliases = clone(intel.contactAliases || {});
  if (!reviewOnly && intel?.lastKnownContacts) {
    result.lastKnownContacts = recordList(intel.lastKnownContacts);
    result.lastKnownContactsOmitted = intel.lastKnownContactsOmitted || 0;
  }
  if (development.checks) {
    const check = record => {
      if (!Object.isFrozen(record)) throw new TypeError("Published fleet evidence must be frozen.");
    };
    for (const field of ["bearings", "operations", "messages"]) for (const record of result[field] || []) check(record);
    if (result.survey) check(result.survey);
  }
  return result;
}
function receiverMembers(w, ship) {
  const state = w.contactBubbles, group = state && Bubbles.groupFor(state, ship.id);
  return group ? group.members.map(i => state.ids[i]) : [ship.id];
}
function reviewContacts(intel) {
  const stored = Object.values(intel.contacts || {});
  return clone(stored.map(q => sweepPublication(intel, q)).map(contact =>
    Object.fromEntries(reviewContactFields.filter(key => contact[key] !== undefined).map(key => [key, contact[key]]))))
    .filter(contact => !contact.supersededBy).map(contact => {
      delete contact._numericEvidenceIds;
      if (contact.crossFix && intel.contacts[contact.id].provenance !== undefined)
        contact.provenance = clone(intel.contacts[contact.id].provenance);
      return contact;
    });
}
function receiverPicture(ship) {
  return hullPictures.get(ship) || ship?.receivedIntel;
}
function ensureSurvey(ship) {
  const picture = ensure(ship);
  return picture.survey ||= {};
}
function contactsOf(ship) {
  return receiverPicture(ship)?.contacts;
}
function contactOf(ship, id) {
  return receiverPicture(ship)?.contacts?.[id];
}
function contactAliasesOf(ship) {
  return receiverPicture(ship)?.contactAliases;
}
function retiredContactsOf(ship) {
  return receiverPicture(ship)?.retiredContacts;
}
function originContactOf(ship, key) {
  return key ? (ship?.receivedIntel?.originContacts?.[key] ?? hullPictures.get(ship)?.originContacts?.[key]) : undefined;
}
function friendlyOf(ship, id) {
  return ship?.receivedIntel?.friendly?.[id];
}
function friendliesOf(ship) {
  return ship?.receivedIntel?.friendly;
}
function setFriendlyFix(ship, id, fix) {
  ((ship.receivedIntel ||= {}).friendly ||= {})[id] = fix;
}
function withoutIntel(ship) {
  const { receivedIntel, ...rest } = ship;
  return rest;
}
function withFriendly(ship, fix) {
  if (!fix) return ship;
  return { ...ship, receivedIntel: { friendly: { [fix.id]: fix } } };
}
function detachForPlanning(ship, sameSide, copies) {
  const { receivedIntel, ...own } = ship;
  const source = sameSide && receiverPicture(ship);
  if (!source) return own;
  const { seen, ...picture } = source;
  return { ...own, receivedIntel: Bubbles.copy({ ...picture, friendly: receivedIntel?.friendly }, copies, isSnapshotRecord) };
}
function planningHullEvidence(ship, useLivePicture, fallback) {
  const picture = useLivePicture && receiverPicture(ship);
  const { seen, ...evidence } = picture ? { ...picture, friendly: ship?.receivedIntel?.friendly } : fallback ?? {};
  return evidence;
}
function planningIntelligence(ship, intel) {
  return {
    survey: intel?.survey,
    bearings: intel?.bearings,
    operations: Object.values(intel?.operations ?? {}),
    contactAliases: contactAliasesOf(ship),
    friendly: Object.values(intel?.friendly ?? {}),
  };
}
function inheritChildContacts(child, parentId, contacts, cloneFn) {
  if (contacts && contacts.length) {
    const target = ensure(child);
    target.contacts = Object.fromEntries(contacts.map(c => [c.id, cloneFn(c)]));
    touchContacts(target);
  }
  rebindChildContacts(child, parentId, child.id);
}
function rebindChildContacts(child, parentId, ownerId) {
  const target = receiverPicture(child);
  if (!target) return;
  let changed = false;
  for (const key of ["contacts", "retiredContacts"]) {
    if (target[key]) {
      target[key] = Object.fromEntries(
        Object.entries(target[key]).map(([id, contact]) => [id, { ...contact,
          origin: contact.origin || { observerId: parentId, trackId: contact.id }, ownerId }]));
      changed = true;
    }
  }
  if (changed) touchContacts(target);
}
function stripForPlanning(ship, opposing) {
  if (opposing) {
    const { receivedIntel, captainReview, fireControl, fireControlBaseline, fireLedger, ...physical } = ship;
    return physical;
  }
  const picture = receiverPicture(ship);
  if (!picture) return ship;
  const { seen, ...receivedIntel } = picture;
  return { ...ship, receivedIntel: { ...receivedIntel, friendly: ship.receivedIntel?.friendly } };
}
function installPlanningIntel(hull, evidence) {
  hull.receivedIntel = Combat.copyPublication(evidence, isSnapshotRecord);
}
function setProjectedIntel(ship, intel) {
  if (intel) ship.receivedIntel = intel;
}
function setProjectedContacts(ship, contacts) {
  ship.receivedIntel = { ...ship.receivedIntel, contacts };
}
function projectPlanningIntel(source, ship, receiver, ownId, contacts, intelligence) {
  if (receiver && ship.id === ownId) {
    return {
      survey: intelligence.survey, bearings: intelligence.bearings,
      operations: intelligence.operations, messages: intelligence.messages,
      captureStatus: Object.fromEntries((intelligence.captureStatus || []).map(row => [row.moduleId || `hull:${row.shipId}`, row])),
      contactAliases: intelligence.contactAliases, retiredContacts: intelligence.retiredContacts,
      friendly: Object.fromEntries((intelligence.friendly || []).map(fix => [fix.id, fix])),
      contacts: Object.fromEntries(contacts.map(contact => [contact.id, contact])),
    };
  }
  return ship?.receivedIntel;
}
function advanceAt(w, S, context) {
  if (context?.v !== 1 || !Number.isFinite(context.to) || context.to !== w.time)
    throw new Error("Fleet advance requires the current committed absolute epoch.");
  return advance(w, S, context.frame, context);
}
module.exports = { contact, planningContact, measurement, ensure, receive, receiveAndFuse, transmit, sendAddressed, deliverAddressed, addressedPeers, receiverMembers,
  sensorReport, advance, advanceAt, snapshot, observationRecord,
  receiverPicture, ensureSurvey, contactsOf, contactOf, contactAliasesOf, retiredContactsOf, originContactOf, friendlyOf, friendliesOf,
  setFriendlyFix,   withoutIntel, withFriendly, detachForPlanning, planningHullEvidence, planningIntelligence, inheritChildContacts,
  rebindChildContacts, stripForPlanning, installPlanningIntel, setProjectedIntel, setProjectedContacts, projectPlanningIntel,
  settleBubbles, markSweptContacts, publishTacticalPictures, deliveredContact, writableContact, storeContact, setContact, deleteContact, setAlias, receiverContacts, playerContact, playerContactState, reportIdentity, publishPassivePictures, passiveTrustChanged, passiveVisible, sensorHealth, observationContacts,
  refreshFriendlies, friendlyFrame,
  isSnapshotRecord,
  observationEpoch, currentContact, contactSupportAt, resolveContactId,
  surveyReceiverAt, surveyBubbles, trimSurveyBearings, surveyRayLive, editRecordList, storeRecord: immutableRecord, cargoOrigin,
  encodingMetrics: () => ({ ...encoding }) };
