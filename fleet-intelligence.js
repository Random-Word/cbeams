"use strict";
const Combat = require("./combat-model.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const Parameters = require("./ordinary-parameters.js");
const ContactTargeting = require("./contact-targeting.js");
const { devFlags: development } = require("./dev-flags.cjs");
const bubbleRules = w => (w.rules?.version ?? w.rulesVersion ?? 0) >= 20;
const hullPictures = new WeakMap();
const hullLocals = new WeakMap();
const pictureLocals = new WeakMap();
const wrappedPictures = new WeakSet();
const bubbleAdapters = new WeakMap();
const tacticalPictures = new WeakMap(), tacticalImports = new WeakMap();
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
  if (!bubbleRules(w)) return;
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
    const prior = old?.observationId === data.observationId ? old : null;
    touchContacts(intel);
    const received = { ...data, origin: data.origin || { observerId: report.originId, trackId: data.id },
      deliveredAt: prior?.deliveredAt ??
      (report.receiverLocal || report.originId === ship.id ? data.deliveredAt ?? availableAt : availableAt),
      provenance: prior?.provenance ?? data.provenance ?? { evidenceId: report.id, originId: report.originId,
        observedAt: report.observedAt, sentAt: report.sentAt, arrivedAt, availableAt } };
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
      editRecordList(intel.bearings, records => records.push(received)); intel.surveyDirty = true;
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
  for (const key of ["x", "y", "vx", "vy", "epoch", "positionSigma", "velocitySigma", "bearing", "bearingSigma"])
    if (contact[key] !== undefined) summary[key] = contact[key];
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
  touchContacts(picture);
}
function setAlias(picture, fromId, toId) {
  if (!picture) return;
  const aliases = (picture.contactAliases ||= {});
  if (toId === undefined) delete aliases[fromId];
  else aliases[fromId] = toId;
  touchContacts(picture);
}
const passiveDirty = new WeakSet();
function retainPassiveRays(w, picture, data, previous, at) {
  if (w.mode === "tactical" || w.rulesVersion < 18 || data.kind !== "bearing" || data.channel !== "scout" || data._crossFix) return;
  const ray = { ...measurement(data.measurement || data), kind: "bearing", channel: "scout",
    bearing: data.bearing, spectrum: data.spectrum, deliveredAt: data.deliveredAt ?? at,
    angularResolution: data.angularResolution, angularSpread: data.angularSpread, layer: data.layer };
  data._passiveRays = Combat.appendPassiveRay(previous?._passiveRays || data._passiveRays || [], ray, at);
  passiveDirty.add(picture);
}
function publishPassivePictures(w, S) {
  if (w.mode === "tactical") return;
  let config;
  for (const ship of w.ships) {
    const picture = hullPictures.get(ship) || ship.receivedIntel;
    if (!ship.alive || !picture || !passiveDirty.has(picture)) continue;
    passiveDirty.delete(picture);
    const contacts = Object.values(picture.contacts).filter(q => q._passiveRays || q._crossFix)
      .map(q => writableContact(picture, q));
    const obs = { contacts };
    config ||= { ...S.SENSOR, rulesVersion: w.rulesVersion, signalPropagation: w.signalPropagation };
    Combat.publishPassiveFixes(obs, ship, w.time, config, {
      cacheOwner: picture, changed() { touchContacts(picture); },
      newContact() {
        return Combat.allocateContactId(ship.id,
          ship.receiverIdentityCounters ||= { contacts: 0, observations: 0, scans: 0 });
      },
    });
    for (const q of contacts) {
      picture.contacts[q.id] = q;
      if (bubbleRules(w)) storeContact(picture, q);
      if (!bubbleRules(w)) {
        const side = w.intel[ship.side].contacts, prior = findSideContact(side, ship.id, q.id);
        const data = { ...q, ownerId: ship.id };
        if (prior) side[side.indexOf(prior)] = data; else pushSideContact(side, data);
      }
    }
  }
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
const exactAllies = w => (w.rules?.version ?? w.rulesVersion ?? 0) >= 19;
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
  if (!exactAllies(w)) return;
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
  "stateEpoch", "measurementEpoch", "measurementRangeEstimateKm", "observationId", "evidenceIds", "evidenceIdsOmitted", "originReceiverId",
  "origin", "cargoOrigin", "aliases", "estimateReceiverId", "relayPath", "relayHops", "relayPathOmitted", "supersededBy",
  "mergedFrom", "lastMerge", "mergedInto", "retiredAt", "resolvedWith", "angularResolution", "angularSpread"];
// Rules v18 received band evidence (absent on v17 contacts).
contactFields.push("spectrum", "bands");
const reviewContactFields = ["id", "kind", "epoch", "measurementEpoch", "deliveredAt", "layer", "x", "y",
  "vx", "vy", "positionSigma", "velocitySigma", "bearing", "bearingSigma",
  "origin", "supersededBy", "mergedInto", "mergedFrom", "bands"];
reviewContactFields.push("crossFix");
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
function passiveCrossFix(c) {
  return c.channel === "passive-cross-fix" || c.provenance?.kind === "passive-cross-fix";
}
function retainReceiverMetadata(data, c) {
  Object.assign(data, Combat.contactEstimator(c));
  if (!c.crossFix) return;
  data.crossFix = contactField(c.crossFix);
  if (c.provenance?.kind === "passive-cross-fix")
    data.provenance = { ...data.provenance, kind: c.provenance.kind, policy: c.provenance.policy };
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
// During one fleet advance, receive() is the only writer of the side contact
// lists and never changes an entry's (ownerId, id). A per-array index table
// keeps relay delivery linear without module-global state or re-entrancy collisions.
const activeSideContactIndexes = new WeakMap();
function sideContactIndex(contacts) {
  let index = activeSideContactIndexes.get(contacts);
  if (!index) return null;
  if (index.size === 0 && contacts.length > 0) {
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i], key = `${c.ownerId}|${c.id}`;
      if (!index.has(key)) index.set(key, i);
    }
  }
  return index;
}
function findSideContact(contacts, ownerId, id) {
  const index = sideContactIndex(contacts);
  if (!index) return contacts.find(c => c.id === id && c.ownerId === ownerId);
  const at = index.get(`${ownerId}|${id}`);
  return at === undefined ? undefined : contacts[at];
}
function pushSideContact(contacts, contact) {
  const index = sideContactIndex(contacts);
  contacts.push(contact);
  if (!index) return;
  const key = `${contact.ownerId}|${contact.id}`;
  if (!index.has(key)) index.set(key, contacts.length - 1);
}
function originKey(origin) {
  return `${origin.observerId}\n${origin.trackId}`;
}
function origins(data) {
  return data.origin ? [data.origin] : [];
}
function reportIdentity(w, source, data, kind = "contact") {
  if (Number.isSafeInteger(data.observationId)) return data.observationId;
  const radio = w.fleetRadio ||= { pending: [], published: {} };
  const table = bubbleRules(w) ? w.contactBubbles : { ids: radio.originIds ||= w.ships.map(h => h.id).sort(),
    origins: radio.originWords ||= [] };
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
function retireContact(w, ship, old, survivor, at = w.time) {
  if (!old || old.id === survivor.id) return;
  const intel = ensure(ship);
  (intel.retiredContacts ||= {})[old.id] = { ...old, supersededBy: survivor.id, retiredAt: at };
  (intel.contactAliases ||= {})[old.id] = survivor.id;
  for (const origin of origins(old)) (intel.originContacts ||= {})[originKey(origin)] = survivor.id;
  delete intel.contacts[old.id];
  Bubbles.normalizeAliases(intel.contactAliases, new Set(Object.keys(intel.contacts)));
  touchContacts(intel);
  const prior = findSideContact(w.intel[ship.side].contacts, ship.id, old.id);
  if (prior) { prior.supersededBy = survivor.id; prior.retiredAt = at; }
}
function promoteContact(w, ship, old, survivor) {
  const intel = ensure(ship);
  survivor.origin ||= { observerId: ship.id, trackId: survivor.id };
  survivor.mergedFrom = [...new Set([...(survivor.mergedFrom || []), ...(old ? [old.id] : [])])];
  if (old?.origin) survivor.aliases = [...new Set([...(survivor.aliases || []), old.id,
    `fleet:${ContactTargeting.encodePair(old.origin.observerId, old.origin.trackId)}`])];
  for (const origin of origins(survivor)) (intel.originContacts ||= {})[originKey(origin)] = survivor.id;
  retireContact(w, ship, old, survivor);
}
function receive(w, ship, report, { at = w.time, arrivedAt = at, availableAt = at } = {}) {
  if (Number.isSafeInteger(report.data.observationId) && report.id !== report.data.observationId)
    report = { ...report, id: report.data.observationId };
  if (bubbleRules(w)) { settleBubbles(w); return receiveBubble(w, ship, report, { at, arrivedAt, availableAt }); }
  if (!Number.isFinite(arrivedAt) || !Number.isFinite(availableAt) || availableAt < arrivedAt ||
      !Number.isFinite(at) || availableAt > at + 1e-8)
    throw new Error("Fleet evidence cannot be available before physical arrival or after its receiver epoch.");
  // Only raw passive observations travel between receivers; each receiver fits its own range.
  if (report.kind === "contact" && !report.receiverLocal && passiveCrossFix(report.data)) return false;
  const seen = ship.receivedIntel?.seen || {}, hasMeasurement = report.kind === "contact" && report.data.measurement;
  const fresh = !seen[report.id];
  if (!fresh && (!hasMeasurement || !report.receiverLocal)) return false;
  const input = hasMeasurement ? contact(report.data) : report.data;
  const origin = report.kind === "contact" ? report.data.origin ||
    { observerId: report.receiverLocal ? ship.id : report.originId, trackId: report.data.id } : null;
  const knownOrigins = origin ? [origin] : [];
  const bindings = ship.receivedIntel?.originContacts || {};
  for (const id of report.data.aliases || []) {
    const address = Combat.fleetContactAddress(id);
    if (address) knownOrigins.push({ observerId: address[0], trackId: address[1] });
  }
  const boundIds = knownOrigins.map(o => bindings[originKey(o)]).filter(Boolean);
  const boundId = boundIds.find(id =>
    ship.receivedIntel?.contacts?.[resolveContactId(ship, id)]?.origin?.observerId === ship.id) || boundIds[0];
  const localId = origin ? resolveContactId(ship, boundId ||
    (report.receiverLocal ? report.data.id : origin.observerId === ship.id ? origin.trackId :
      `report:${origin.observerId}:${origin.trackId}`)) : report.data.id;
  const oldContact = report.kind === "contact" && ship.receivedIntel?.contacts?.[localId];
  const priorMeasurement = oldContact?.observationId === report.data.observationId ? oldContact : undefined;
  const originalProvenance = priorMeasurement?.provenance ||
    !fresh && oldContact?.observationId === report.data.observationId && oldContact.provenance;
  const receiptProvenance = { evidenceId: report.id, originId: report.originId,
    observedAt: report.observedAt, sentAt: report.sentAt, arrivedAt,
    ...(w.signalPropagation === "instant-v1" ? { availableAt } : {}) };
  let data = { ...copyContact(input),
    provenance: originalProvenance || receiptProvenance };
  if (report.receiverLocal) retainReceiverMetadata(data, report.data);
  if (priorMeasurement?.measurement)
    data.measurement = priorMeasurement.measurement;
  else if (!fresh && oldContact?.observationId === data.observationId && oldContact.measurement)
    data.measurement = oldContact.measurement;
  const intel = ensure(ship);
  if (fresh) intel.seen[report.id] = true;
  if (report.kind === "contact") {
    // A report remains a source-frame estimate, not a new independent observation.
    data.id = localId;
    data.estimateReceiverId = input.estimateReceiverId ?? origin.observerId;
    data.origin = oldContact?.origin || origin;
    for (const o of knownOrigins) {
      const other = bindings[originKey(o)];
      if (other && other !== localId) retireContact(w, ship, intel.contacts[other], data, at);
    }
    intel.originContacts ||= {};
    intel.originContacts[originKey(data.origin)] = localId;
    if (oldContact?.numericMutable && !Object.isFrozen(oldContact) && data.kind === "bearing") {
      for (const key of Object.keys(data)) oldContact[key] = data[key];
      data = oldContact;
    }
    data.deliveredAt = originalProvenance?.availableAt ?? (fresh ? availableAt :
      priorMeasurement?.provenance?.availableAt ?? oldContact?.deliveredAt ?? data.deliveredAt ?? availableAt);
    retainPassiveRays(w, intel, data, oldContact, at);
    noteExperimentMeasurement(ship, data, at);
    const old = intel.contacts[data.id];
    if (!old || (report.receiverLocal || (observationEpoch(old) ?? -Infinity) <= (observationEpoch(data) ?? -Infinity)) &&
        (old.epoch ?? -Infinity) <= (data.epoch ?? -Infinity)) {
      intel.contacts[data.id] = data;
      touchContacts(intel);
      if (!report.receiverLocal) {
        const contacts = w.intel[ship.side].contacts, prior = findSideContact(contacts, ship.id, data.id);
        const delivered = { ...copyContact(data), ownerId: ship.id };
        if (prior) Object.assign(prior, delivered); else pushSideContact(contacts, delivered);
      }
    }
  } else if (report.kind === "beacon") {
    immutableRecord(data);
    editRecordList(intel.bearings, records => {
      records.push(data);
      const sameChannel = records.filter(b => b.anchored === data.anchored);
      if (sameChannel.length > 1024) {
        const oldest = sameChannel[0];
        records.splice(records.indexOf(oldest), 1);
        delete intel.seen[oldest.provenance.evidenceId];
      }
    });
    intel.surveyDirty = true;
  }
  else if (report.kind === "operation") {
    const key = `${report.originId}:${data.bodyId}`, old = intel.operations[key];
    if (!old || old.receivedAt <= data.receivedAt) intel.operations[key] = immutableRecord(data);
  }
  else if (report.kind === "message") editRecordList(intel.messages, records => records.push(immutableRecord(data)));
  else if (report.kind === "capture-status") storeCaptureStatus(intel.captureStatus ||= {}, immutableRecord(data));
  else if (report.kind === "friendly") {
    const old = intel.friendly[report.originId];
    if (!old || old.epoch <= data.epoch) intel.friendly[report.originId] = {
      ...data, ...(old?.threat && !data.threat ? { threat: old.threat } : {}) };
  } else if (report.kind === "friendly-threat") {
    const friendly = intel.friendly[report.originId] ||= { id: report.originId };
    if (!friendly.threatProvenance || friendly.threatProvenance.observedAt <= data.provenance.observedAt) {
      friendly.threat = data.threat;
      friendly.threatProvenance = { ...data.provenance, availableAt };
    }
  } else throw new Error("Unknown fleet intelligence report kind.");
  return fresh;
}
function transmit(w, S, source, kind, data, recipients, { at = w.time } = {}) {
  if (bubbleRules(w)) return transmitBubble(w, S, source, kind, data, recipients, { at });
  if (kind === "friendly" && exactAllies(w)) return;
  if (kind === "contact" && passiveCrossFix(data)) return;
  const observedAt = observationEpoch(data) ?? data.receivedAt ?? at;
  const id = reportIdentity(w, source, data, kind);
  if (kind === "contact") {
    if (data.crossFix !== undefined || data.provenance !== undefined) {
      data = { ...data };
      delete data.crossFix; delete data.provenance;
    }
  }
  if (kind === "contact") data = { ...data,
    origin: data.origin || { observerId: source.id, trackId: data.id } };
  if (kind === "contact") {
    const path = [...(data.relayPath || []), source.id];
    data = { ...data, relayPath: path.slice(-8), relayHops: (data.relayHops || 0) + 1,
      relayPathOmitted: (data.relayPathOmitted || 0) + Math.max(0, path.length - 8) };
  }
  const state = w.fleetRadio ||= { pending: [], published: {} };
  const key = `${source.id}:${kind}:${kind === "contact" ? originKey(data.origin) : data.id || data.evidenceId || id}`;
  if (state.published[key] === id) return;
  const report = { id, kind, originId: source.id, observedAt, sentAt: at, data: copyContact(data) };
  const receivers = w.ships.filter(s => s.alive && s.side === source.side && s.id !== source.id &&
      S.Space.sameLayer(s, source) && (!recipients || recipients.includes(s.id)));
  state.published[key] = id;
  receive(w, source, kind === "contact" ? { ...report, receiverLocal: true } : report, { at });
  for (const receiver of receivers) {
    const pending = { ...report, receiverId: receiver.id, layer: S.Space.layer(source),
      receiverSegment: receiver.layerSegment || receiver.segment || 0, x: source.x, y: source.y };
    if (w.signalPropagation === "instant-v1") receiveAndFuse(w, S, receiver, pending, { at, arrivedAt: at, availableAt: at });
    else {
      if (state.pending.length >= 100000) throw new Error("Fleet radio pending-report safety limit exceeded.");
      state.pending.push(pending);
    }
  }
}
function sensorReport(w, S, report, processedContact, context = {}) {
  const id = report.data.observerId || report.data.ownerId;
  const source = w.ships.find(s => s.id === id && s.alive);
  if (!source) return;
  const data = report.type === "contact" ?
    bubbleRules(w) ? processedContact : contact(processedContact) : report.data;
  transmit(w, S, source, report.type, data, undefined, context);
  if (report.type === "contact") processedContact.observationId = data.observationId;
}
function surveyReceiverAt(w, S, ship, at) {
  if (!Number.isFinite(at)) throw new Error("Receiver fusion requires a finite absolute epoch.");
  const received = ensure(ship);
  if (!received.surveyDirty) return false;
  const previous = received.survey;
  const intel = { nextId: 1, ...(received.survey || {}),
    bearings: received.bearings.slice(), contacts: [] };
  if (S.copySurveyState) S.copySurveyState(intel);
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
function advance(w, S, frame, context = {}) {
  const owned = [];
  for (const side of ["a", "b"]) {
    const list = w.intel?.[side]?.contacts;
    if (list && !activeSideContactIndexes.has(list)) {
      activeSideContactIndexes.set(list, new Map());
      owned.push(list);
    }
  }
  try { return advanceScoped(w, S, frame, context); }
  finally { for (let i = 0; i < owned.length; i++) activeSideContactIndexes.delete(owned[i]); }
}
function advanceScoped(w, S, frame, context) {
  refreshFriendlies(w);
  if (bubbleRules(w)) return advanceBubbles(w, S, frame);
  const state = w.fleetRadio ||= { pending: [], published: {} };
  // Tactical fire control already transports raw sensor observations. Do not
  // broadcast its fused remote tracks again as independent measurements.
  if (frame) for (const c of frame.contacts || []) {
    if (c.numericMutable) continue;
    const ship = w.ships.find(s => s.id === c.ownerId && s.alive);
    if (!ship) continue;
    const data = contact(S.contactClock(c, w.engagement?.originTime || 0));
    retainReceiverMetadata(data, c);
    const originId = data.sourceId || data.sensorSourceId || ship.id;
    receive(w, ship, { id: reportIdentity(w, ship, data), kind: "contact",
      originId, receiverLocal: true, observedAt: data.measurementEpoch ?? data.epoch,
      sentAt: data.measurement ? w.time : data.deliveredAt, data });
  }
  for (const ship of w.ships.filter(s => s.alive)) {
    ensure(ship);
    if (!exactAllies(w) && w.time >= (ship.nextFleetReport ?? 0)) {
      transmit(w, S, ship, "friendly", { id: ship.id, name: ship.name, layer: S.Space.layer(ship),
        x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, epoch: w.time });
      ship.nextFleetReport = w.time + 60;
    }
  }
  const pending = [];
  for (const report of state.pending) {
    const ship = w.ships.find(s => s.id === report.receiverId);
    if (!ship?.alive || S.Space.layer(ship) !== report.layer || (ship.layerSegment || 0) !== report.receiverSegment) continue;
    if (Math.hypot(ship.x - report.x, ship.y - report.y) > S.RULES.lightSpeed * (w.time - report.sentAt) + 1e-8) {
      pending.push(report); continue;
    }
    let arrivedAt = w.time;
    if (context.poseAt && Number.isFinite(context.from)) {
      let lo = Math.max(report.sentAt, context.from), hi = w.time;
      const reached = at => {
        const pose = context.poseAt(ship.id, at);
        return pose && S.Space.layer(pose) === report.layer &&
          Math.hypot(pose.x - report.x, pose.y - report.y) <= S.RULES.lightSpeed * (at - report.sentAt);
      };
      if (reached(lo)) hi = lo;
      else for (let i = 0; i < 48; i++) { const mid = (lo + hi) / 2; if (reached(mid)) hi = mid; else lo = mid; }
      arrivedAt = hi;
    }
    receive(w, ship, report, { arrivedAt, availableAt: w.time });
  }
  state.pending = pending;
  publishPassivePictures(w, S);
  for (const ship of w.ships) if (ship.alive && ship.receivedIntel?.surveyDirty) surveyReceiverAt(w, S, ship, w.time);
}
function advanceBubbles(w, S, frame) {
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
  surveyBubbles(w, S, byId);
}
function surveyBubbles(w, S, byId = shipByIdMap(w)) {
  for (const group of w.contactBubbles.groups) {
    const ship = byId.get(w.contactBubbles.ids[group.members[0]]);
    if (hullPictures.get(ship)?.surveyDirty) surveyReceiverAt(w, S, ship, w.time);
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
  return publishedContact(ensure(ship), q);
}
function receiverContacts(ship) {
  const picture = ensure(ship);
  return Object.values(picture.contacts).filter(q=>!q.supersededBy&&!q.mergedInto)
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
    if (!borrowed && !settlement) continue;
    for (const [id, q] of Object.entries(picture.contacts)) {
      const contact = publishedContact(picture, q);
      const projected = contact === q && q._measurement && settlement ? settlement.project(q, ship.id) : contact;
      if (projected === q && !q._measurement && isSnapshotRecord(q)) continue;
      picture.contacts[id] = immutableRecord(Combat.copyPublication({ ...projected,
        ...Combat.contactEstimator(q), _estimateBase: Combat.retainContactEstimate(projected) }, isSnapshotRecord));
    }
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
    const contact = publishedContact(intel, q);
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
  const state = w.contactBubbles, group = bubbleRules(w) && state && Bubbles.groupFor(state, ship.id);
  return group ? group.members.map(i => state.ids[i]) : [ship.id];
}
function reviewContacts(intel) {
  const stored = Object.values(intel.contacts || {});
  return clone(stored.map(q => publishedContact(intel, q)).map(contact =>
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
function planningIntelligence(ship, intel, planningSurvey) {
  return {
    survey: planningSurvey ?? intel?.survey,
    bearings: intel?.bearings,
    operations: planningSurvey?.operations ?? Object.values(intel?.operations ?? {}),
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
module.exports = { contact, measurement, ensure, receive, receiveAndFuse, transmit, sendAddressed, deliverAddressed, addressedPeers, receiverMembers,
  sensorReport, advance, advanceAt, snapshot, observationRecord,
  receiverPicture, ensureSurvey, contactsOf, contactOf, contactAliasesOf, retiredContactsOf, originContactOf, friendlyOf, friendliesOf,
  setFriendlyFix,   withoutIntel, withFriendly, detachForPlanning, planningHullEvidence, planningIntelligence, inheritChildContacts,
  rebindChildContacts, stripForPlanning, installPlanningIntel, setProjectedIntel, setProjectedContacts, projectPlanningIntel,
  settleBubbles, publishTacticalPictures, deliveredContact, writableContact, storeContact, setContact, deleteContact, setAlias, receiverContacts, playerContact, playerContactState, reportIdentity, publishPassivePictures,
  refreshFriendlies, friendlyFrame,
  isSnapshotRecord,
  observationEpoch, currentContact, resolveContactId, promoteContact,
  surveyReceiverAt, surveyBubbles, editRecordList, storeRecord: immutableRecord, cargoOrigin,
  encodingMetrics: () => ({ ...encoding }) };
