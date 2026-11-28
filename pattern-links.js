"use strict";
const Fleet = require("./fleet-intelligence.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const Combat = require("./combat-model.js");
const Spectral = require("./spectral-law.js");
const Commands = require("./play-commands-core.js");
const Flight = require("./pattern-flight.js");

const FORMAT = "cbeams.pattern.links/1";
const streamFor = verb => verb === "clear-cue" ? "cue" :
  verb === "resume-slot" || verb === "recall" ? "flight" : verb;
const kinds = ["sensor", "deceiver", "laser", "shield"];
const template = dispatch => dispatch.verb === "set-posture" ? `set-posture:${dispatch.doctrine}` : dispatch.verb;
const verbFor = id => id.split(":")[0];
const observationId = q => q.observationId ?? q.measurement?.observationId ?? q._measurement?.observationId;
const quantize = angle => Math.round(angle * 1e6) / 1e6;
const readyDelay = .5;
const pathKey = path => path.join("/");
const reviewScratch = new WeakMap();

function pin(root, allocated) {
  const grants = [], coordinators = [];
  for (const row of allocated) {
    const streams = new Map();
    for (const verb of row.member.link.verbs) {
      const field = streamFor(verb);
      if (!streams.has(field)) streams.set(field, []);
      streams.get(field).push(verb);
    }
    for (const [field, verbs] of streams) {
      let issuer = row.parent;
      const intersects = ancestor => ancestor.member?.link.verbs.some(v => streamFor(v) === field);
      const owns = ancestor => ancestor.node.dispatch.some(r =>
        streamFor(r.dispatch.verb) === field && r.members.keys.includes(row.member.key));
      let allowed = verbs;
      if (!owns(issuer)) for (let ancestor = issuer; ancestor.parent && intersects(ancestor); ancestor = ancestor.parent) {
        const intersection = allowed.filter(v => ancestor.member.link.verbs.includes(v));
        if (!intersection.length) break;
        allowed = intersection;
        issuer = ancestor.parent;
      }
      const ids = allowed.flatMap(v => v === "set-posture" ?
        (row.role.program.doctrines || []).map(d => `${v}:${d.id}`) : [v]);
      if (ids.length) grants.push({ issuerHull: issuer.childId, recipientPath: row.path, recipient: row.childId,
        allowedTemplateIds: ids, fieldMask: [field], grantGeneration: 1 });
    }
  }
  for (const lead of [root, ...allocated]) {
    const rules = lead.node?.dispatch;
    if (!rules || !grants.some(g => g.issuerHull === lead.childId)) continue;
    coordinators.push({ issuer: lead.childId, frame: lead.formation.frame, inputs: lead.inputs, zone: lead.formation.zone,
      period: lead.role.program.reviewSeconds ?? 15,
      rules: rules.map(rule => ({ rule, recipients: grants.flatMap((grant, index) =>
        grant.issuerHull === lead.childId && grant.recipientPath.length === lead.path.length + 1 &&
        rule.members.keys.includes(grant.recipientPath.at(-1)) && grant.allowedTemplateIds.includes(template(rule.dispatch)) ?
          [index] : []) })) });
  }
  return { grants, coordinators };
}
function install(instance, grants, coordinators, slots, roles, ships) {
  if (!grants?.length && !coordinators?.length) return;
  const roleByKey = new Map(roles.map(role => [role.key, role]));
  instance.links = { format: FORMAT, grants: grants.map(grant => ({ ...grant, instance: instance.id })),
    coordinators: coordinators.map(row => ({ ...row, state: {} })) };
  for (const slot of slots) {
    const ship = ships.find(s => s.id === slot.shipId);
    const role = roleByKey.get(slot.role);
    const incoming = {};
    for (const grant of instance.links.grants) if (grant.recipient === ship.id)
      incoming[grant.fieldMask[0]] = { issuer: grant.issuerHull, generation: grant.grantGeneration,
        templates: grant.allowedTemplateIds, seq: 0 };
    if (!Object.keys(incoming).length) continue;
    const hardware = {};
    for (const module of ship.inventory) if (slot.moduleIds.includes(module.id))
      (hardware[module.type] ||= []).push(module.id);
    ship.patternSlot.link = { incoming, hardware, conditions: role.conditions ?? [], latches: {},
      overridden: {}, status: "baseline", parent: slot.parentId ?? instance.leadId };
  }
}
function poseAngle(S, w, ship, frame, inputs, at) {
  switch (frame?.kind) {
    case "map": return frame.angleRad;
    case "leadVelocity": return ship.vx || ship.vy ? Math.atan2(ship.vy, ship.vx) : null;
    case "bodyNormal": {
      if (S.Space.layer(ship) !== 0) return null;
      const body = S.bodyPose(w.bodies, inputs[frame.bodyInput], at);
      return body && (ship.x !== body.x || ship.y !== body.y) ? Math.atan2(ship.y - body.y, ship.x - body.x) : null;
    }
    default: return null;
  }
}
const live = ship => ship && Bubbles.live(ship);
const eligible = (ship, ids) => ids?.some(id => ship.inventory.some(m => m.id === id && m.hp > 0));
function available(ship, q, at) {
  return q?.kind === "track" && !q.supersededBy && !q.mergedInto && q.retiredAt == null &&
    q.layer === (ship.layer ?? 0) && q.deliveredAt <= at;
}
function sample(ship, q, at, scratch, age, sigma) {
  if (!available(ship, q, at)) return null;
  const observedAt = Fleet.observationEpoch(q);
  if (!Number.isFinite(observedAt) || observedAt > at || at - observedAt > age || observationId(q) == null) return null;
  const state = Fleet.playerContactState(q, at, scratch);
  if (!Number.isFinite(state.positionSigma) || state.positionSigma > sigma || !Number.isFinite(state.x) ||
      !Number.isFinite(state.y) || !(state.epoch <= at)) return null;
  return state;
}
function bandHit(q, when, at) {
  if (!when.band) return true;
  const band = Spectral.bandEvidence(q.bands, when.band, at);
  return band.epoch != null && at - band.epoch <= when.maxAgeSeconds && band.confidence >= when.minConfidence;
}
function boundary(zone, dx, dy, c, s) {
  return zone.kind === "disc" ? Math.hypot(dx, dy) - zone.radiusKm :
    Math.max(Math.abs(c * dx + s * dy) - zone.halfForwardKm, Math.abs(c * dy - s * dx) - zone.halfLateralKm);
}
function latch(prior, when, id, epoch, km, crossed = false) {
  const same = prior?.id === id && epoch >= prior.epoch;
  const held = same && prior.active && km < when.exitMarginKm;
  return held || (when.trigger === "crossing" ? km <= 0 && (crossed ||
    (same && epoch > prior.epoch && prior.km > 0 && epoch - prior.epoch <= when.maxAgeSeconds)) : km <= when.enterMarginKm);
}
function queue(w, grant, id, at, expiresAt, operand, commanderStaged) {
  const seq = (grant.seq || 0) + 1;
  const intent = { instanceId: grant.instance, generation: grant.grantGeneration, issuer: grant.issuerHull,
    recipient: grant.recipient, seq, template: id, issuedAt: at, expiresAt,
    ...(commanderStaged ? { commanderStaged: true } : {}),
    ...(operand ? { operand, ...(operand.observedAt !== undefined ? { observedAt: operand.observedAt } : {}) } : {}) };
  if (!Fleet.sendAddressed(w, intent, at + readyDelay)) return false;
  grant.seq = seq;
  if (id === "recall") grant.recall = { seq, expiresAt, status: "sent" };
  return true;
}
function resolve(ship, operand) {
  const id = operand.contactId;
  // An alias confirms a merge, not the identity of the qualified estimate.
  if (Object.hasOwn(Fleet.contactAliasesOf(ship) || {}, id)) return null;
  const q = Fleet.contactOf(ship, id);
  if (!q) return null;
  const delivered = Fleet.deliveredContact(ship, q);
  const epoch = Fleet.observationEpoch(delivered);
  return epoch > operand.observedAt ||
    epoch === operand.observedAt && observationId(delivered) === operand.observationId ? delivered : null;
}
function receive(instances, ships, intent, deliveredAt) {
  const instance = instances.find(row => row.id === intent.instanceId);
  if (!instance?.links) return;
  if (intent.template === "recall-ack") {
    const grant = instance.links.grants.find(g => g.issuerHull === intent.recipient && g.recipient === intent.issuer &&
      g.grantGeneration === intent.generation && g.recall?.seq === intent.seq);
    if (grant?.recall.status === "sent") grant.recall.status = intent.operand.status;
    return;
  }
  const mark = ships.get(intent.recipient)?.patternSlot;
  if (mark?.instanceId !== intent.instanceId) return;
  const field = intent.template === "revoke" ? intent.operand.field : streamFor(verbFor(intent.template));
  const channel = mark.link?.incoming[field];
  if (!channel || channel.issuer !== intent.issuer || channel.generation !== intent.generation ||
      intent.seq <= channel.seq || channel.revoked) return;
  if (intent.template !== "revoke" && !channel.templates.includes(intent.template)) return;
  channel.seq = intent.seq;
  channel.mail = { intent, deliveredAt };
}
function updateSlot(w, S, instance, slot, ship, ships, at, scratch, transitions) {
  const mark = ship.patternSlot, link = mark?.link;
  if (!mark) return;
  const parent = ships.get(slot.parentId ?? instance.leadId);
  const angle = !mark.station && slot.frame && slot.frame.kind !== "map" && live(parent) && (parent.layer ?? 0) === (ship.layer ?? 0) ?
    poseAngle(S, w, parent, slot.frame, slot.inputs, at) : null;
  if (angle !== null) {
    const next = quantize(Math.atan2(Math.sin(angle + Math.atan2(slot.lateralKm, slot.forwardKm)),
      Math.cos(angle + Math.atan2(slot.lateralKm, slot.forwardKm))));
    if (next !== mark.outwardHeading) { mark.outwardHeading = next; mark.revision++; }
  }
  if (!link) return;
  let stale = false, change = false;
  for (const [field, channel] of Object.entries(link.incoming)) {
    const local = Fleet.addressedPeers(ships.get(channel.issuer), ship);
    stale ||= !local;
    const mail = channel.mail;
    if (mail) {
      delete channel.mail;
      const { intent, deliveredAt } = mail, verb = verbFor(intent.template);
      if (verb === "revoke") {
        channel.revoked = true;
        delete channel.directive;
        change = true;
      } else if (local && intent.expiresAt > at && (field === "flight" || !link.overridden[field])) {
        if (field === "flight") transitions.push({ ship, instance, slot, intent, revision: ship.flightRevision || 0 });
        else channel.directive = verb === "clear-cue" ? undefined : { ...intent, deliveredAt };
        change = true;
      }
    }
    if (channel.directive && (!local || channel.directive.expiresAt <= at || link.overridden[field])) {
      delete channel.directive;
      change = true;
    }
  }
  const cue = link.incoming.cue?.directive, operand = cue?.operand, q = operand && resolve(ship, operand);
  const p = q && sample(ship, q, at, scratch, 180, Infinity);
  let qualified = false;
  for (const { key, when } of link.conditions) {
    const prior = link.latches[key];
    const valid = p && at - operand.observedAt <= when.maxAgeSeconds && operand.sigmaKm <= when.maxSigmaKm &&
      p.positionSigma <= when.maxSigmaKm;
    const crossing = operand?.crossing, crossed = crossing && at - crossing.observedAt <= when.maxAgeSeconds &&
      crossing.sigmaKm <= when.maxSigmaKm;
    const active = !!valid && latch(prior, when, q.id, operand.observedAt, operand.boundaryKm, crossed);
    const hit = active && bandHit(q, when, at);
    if (!!prior?.hit !== hit || !!prior?.active !== active) change = true;
    qualified ||= hit;
    if (valid) {
      if (!prior || prior.id !== q.id || prior.epoch !== operand.observedAt ||
          prior.km !== operand.boundaryKm || prior.active !== active || prior.hit !== hit)
        link.latches[key] = { id: q.id, epoch: operand.observedAt, km: operand.boundaryKm, active, hit };
    }
    else if (prior) delete link.latches[key];
  }
  if (change) {
    mark.directive = qualified ? { contactId: q.id, expiresAt: cue.expiresAt, deliveredAt: cue.deliveredAt,
      observedAt: operand.observedAt, boundaryKm: operand.boundaryKm,
      conditions: Object.fromEntries(link.conditions.map(({ key }) => [key, !!link.latches[key]?.hit])) } : null;
    mark.revision++;
  }
  link.status = stale ? "link-stale" : cue && !qualified ? "cue-unavailable" : qualified ? "cued" :
    Object.values(link.incoming).every(c => c.revoked) ? "revoked" : "baseline";
}
function selectRow(w, S, issuer, coordinator, rule, state, at, scratch) {
  const angle = poseAngle(S, w, issuer, coordinator.frame, coordinator.inputs, at);
  if (angle === null) return null;
  const c = Math.cos(angle), s = Math.sin(angle), when = rule.when;
  const laser = issuer.captain?.fleetDirective?.systems?.laser ?? issuer.systems.laser;
  const priorities = laser?.targetIds || (laser?.targetId ? [laser.targetId] : []);
  const rank = new Map(priorities.map((id, i) => [id, i]));
  let best = null, outside = null, bestRank = Infinity, outsideRank = Infinity;
  for (const raw of Object.values(Fleet.contactsOf(issuer) || {})) {
    const q = Fleet.deliveredContact(issuer, raw), p = sample(issuer, q, at, scratch, when.maxAgeSeconds, when.maxSigmaKm);
    if (!p) continue;
    const dt = at - p.epoch, x = p.x + (p.vx || 0) * dt, y = p.y + (p.vy || 0) * dt;
    const km = boundary(coordinator.zone, x - issuer.x, y - issuer.y, c, s);
    const epoch = Fleet.observationEpoch(q), order = rank.get(q.id) ?? Infinity;
    const active = latch(state.sample, when, q.id, epoch, km);
    const better = active && (!best || order < bestRank || order === bestRank && q.id < best.contactId) && bandHit(q, when, at);
    const betterOutside = !outside || order < outsideRank || order === outsideRank && q.id < outside.contactId;
    if (!better && !betterOutside) continue;
    const previous = state.sample;
    const crossing = active && previous?.id === q.id && (previous.crossing ||
      (epoch > previous.epoch && epoch - previous.epoch <= when.maxAgeSeconds && previous.km > 0 && km <= 0 ?
        { observedAt: previous.epoch, sigmaKm: previous.sigmaKm } : null));
    const choice = { contactId: q.id, observationId: observationId(q), observedAt: epoch, boundaryKm: km,
      sigmaKm: p.positionSigma, ...(crossing ? { crossing } : {}), x, y, active };
    if (better) { best = choice; bestRank = order; }
    if (betterOutside) { outside = choice; outsideRank = order; }
  }
  const keep = best ?? outside;
  state.sample = keep && { id: keep.contactId, km: keep.boundaryKm, epoch: keep.observedAt, sigmaKm: keep.sigmaKm,
    active: keep.active, crossing: keep.crossing };
  return best;
}
function coordinate(w, S, row, ships, at, scratch, outgoing) {
  const { grants, coordinators } = row.links;
  for (const g of grants) {
    if (!live(ships.get(g.issuerHull))) g.ended = true;
    if (g.recall?.status === "sent" && g.recall.expiresAt <= at) g.recall.status = "no-ack";
  }
  for (const co of coordinators) {
    const issuer = ships.get(co.issuer);
    if (!co.rules.length || !live(issuer) || at < (co.state.nextAt ?? -Infinity)) continue;
    co.state.nextAt = at + co.period;
    const choices = new Map();
    for (const { rule, recipients } of co.rules) {
      if (!Object.hasOwn(co.state, rule.key)) co.state[rule.key] = {};
      const state = co.state[rule.key];
      const best = selectRow(w, S, issuer, co, rule, state, at, scratch.track);
      const local = index => !grants[index].ended && !(grants[index].manualUntil > at) &&
        Fleet.addressedPeers(issuer, ships.get(grants[index].recipient));
      const { members, dwellSeconds, cueLifetimeSeconds } = rule;
      let ranked = [];
      if (best) {
        if (state.contactId === best.contactId && at < state.reassignAt && state.selected.every(local)) ranked = state.selected;
        else {
          const { indices, distances } = scratch, count = members.kind === "nearest" ? members.count : members.keys.length;
          let length = 0;
          for (const index of recipients) if (local(index)) {
            const nav = ships.get(grants[index].recipient), dx = best.x - nav.x, dy = best.y - nav.y;
            const distance = dx * dx + dy * dy, key = grants[index].recipientPath.at(-1);
            let i = length;
            while (i > 0 && (distance < distances[i-1] ||
                distance === distances[i-1] && key < grants[indices[i-1]].recipientPath.at(-1))) i--;
            if (i === count) continue;
            for (let j = Math.min(length, count - 1); j > i; j--) {
              indices[j] = indices[j-1]; distances[j] = distances[j-1];
            }
            indices[i] = index; distances[i] = distance;
            length = Math.min(length + 1, count);
          }
          ranked = length === state.selected?.length && state.selected.every((id, i) => indices[i] === id) ?
            state.selected : Array.from(indices.subarray(0, length));
          state.reassignAt = at + dwellSeconds;
        }
      }
      state.selected = ranked;
      state.contactId = best?.contactId;
      for (const index of ranked) {
        const { x, y, active, ...operand } = best, id = template(rule.dispatch);
        choices.set(index, { id, operand: id === "cue" ? operand : undefined, expires: at + cueLifetimeSeconds });
      }
    }
    for (const { recipients } of co.rules) for (const index of recipients) {
      const grant = grants[index], choice = choices.get(index);
      if (grant.ended || grant.manualUntil > at || !Fleet.addressedPeers(issuer, ships.get(grant.recipient))) {
        delete grant.lastSelection;
        continue;
      }
      const previous = grant.lastSelection;
      if (!choice) {
        if (previous?.id === "cue" && grant.allowedTemplateIds.includes("clear-cue"))
          outgoing.push({ grant, id: "clear-cue", expires: at + 15 });
        delete grant.lastSelection;
        continue;
      }
      if (previous?.id === choice.id && previous.contactId === choice.operand?.contactId &&
          previous.observationId === choice.operand?.observationId && previous.crossing === choice.operand?.crossing?.observedAt &&
          previous.inside === (choice.operand?.boundaryKm <= 0)) continue;
      grant.lastSelection = { id: choice.id, contactId: choice.operand?.contactId,
        observationId: choice.operand?.observationId, crossing: choice.operand?.crossing?.observedAt,
        inside: choice.operand?.boundaryKm <= 0 };
      outgoing.push({ grant, ...choice });
    }
  }
}
function prepare(w, S, at, fleetSettled) {
  const instances = w.patterns?.instances || [];
  if (!w.fleetRadio?.addressed?.length &&
      !instances.some(row => row.links || row.slots.some(slot => slot.frame && !slot.frame.timeout && slot.frame.kind !== "map"))) return;
  const transitions = [], outgoing = [];
  let index = reviewScratch.get(w);
  if (index?.source !== w.ships || index.count !== w.ships.length) {
    index = { source: w.ships, count: w.ships.length, scratch: index?.scratch ??
      { track: Combat.trackScratch(), indices: new Int32Array(16), distances: new Float64Array(16) },
      ships: new Map(w.ships.map(s => [s.id, s])) };
    reviewScratch.set(w, index);
  }
  const { scratch, ships } = index;
  if (!fleetSettled) Fleet.settleBubbles(w);
  Fleet.deliverAddressed(w, at, (intent, deliveredAt) => receive(instances, ships, intent, deliveredAt));
  for (const row of instances) {
    for (const slot of row.slots) {
      const ship = ships.get(slot.shipId);
      if (live(ship)) updateSlot(w, S, row, slot, ship, ships, at, scratch.track, transitions);
    }
    if (row.links) coordinate(w, S, row, ships, at, scratch, outgoing);
  }
  return { outgoing, transitions };
}
function apply(w, S, at, prepared, changed) {
  if (!prepared) return;
  for (const { grant, id, expires, operand } of prepared.outgoing)
    if (!grant.ended) queue(w, grant, id, at, expires, operand);
  for (const { ship, instance, slot, intent, revision } of prepared.transitions) {
    const link = ship.patternSlot?.link;
    const able = link && !link.overridden.flight && eligible(ship, link.hardware.drive) && live(ship) &&
      (ship.flightRevision || 0) === revision;
    let applied = false;
    // Phase 3 admits the dock and owns coupling/gate state; true acknowledges admission, not a merge.
    if (able && intent.template === "recall")
      applied = S.acceptPatternRecall?.(w, { instance, slot, ship, intent, at }) === true;
    else if (intent.template === "resume-slot" && able && !ship.docking && ship.flight.mode !== "station") {
      const parent = w.ships.find(s => s.id === (slot.parentId ?? instance.leadId));
      if (live(parent) && S.Space.layer(parent) === S.Space.layer(ship)) {
        try {
          S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: slot.flight }] },
            { captain: true, assess: false, diagnostics: false, combatWarnings: false });
          const mark = ship.patternSlot, station = mark.station;
          if (station) mark.station = Flight.station(station.frame, { ...slot, flightRevision: ship.flightRevision },
            ship.flight, at, station.heading);
          applied = true;
        } catch (error) {
          if (error.code !== "INVALID_COMMAND") throw error;
          S.record(w, "pattern-resume-unavailable", { side: ship.side, shipId: ship.id, time: at,
            reason: error.issues?.[0]?.code ?? "flight-unavailable" });
        }
      }
    }
    if (applied) changed.push(ship.id);
    if (intent.template === "recall")
      Fleet.sendAddressed(w, { instanceId: instance.id, generation: intent.generation, issuer: ship.id,
        recipient: intent.issuer, template: "recall-ack", seq: intent.seq, issuedAt: at, expiresAt: intent.expiresAt,
        operand: { status: applied ? "applied" : "rejected" } }, at + readyDelay);
  }
}
function posture(ship) {
  return ship.patternSlot?.link?.incoming["set-posture"]?.directive?.template.split(":")[1];
}
function commanderOverride(ship, orders, program) {
  const link = ship.patternSlot?.link;
  if (!link) return;
  for (const [kind, settings] of Object.entries(orders.systems || {})) {
    if (Object.hasOwn(settings, "groups")) link.overridden[kind] = true;
    else if (link.overridden[kind] !== true)
      Object.assign(link.overridden[kind] ||= {}, Object.fromEntries(Object.keys(settings).map(key => [key, true])));
  }
  for (const kind of orders.resetModuleMissions || []) link.overridden[kind] = true;
  for (const id of Object.keys(orders.moduleMissions || {})) {
    const kind = ship.inventory.find(m => m.id === id)?.type;
    if (kind) link.overridden[kind] = true;
  }
  if (orders.flight) link.overridden.flight = true;
  if (program) { link.overridden.cue = true; link.overridden["set-posture"] = true; link.overridden.flight = true; link.replaced = true; }
}
function restrict(ship, patch) {
  const link = ship.patternSlot?.link;
  if (!link || link.replaced) return patch;
  const result = {};
  if (patch.flight && !link.overridden.flight && eligible(ship, link.hardware.drive)) result.flight = patch.flight;
  for (const kind of kinds) if (patch.systems?.[kind] && link.overridden[kind] !== true && eligible(ship, link.hardware[kind])) {
    const entries = Object.entries(patch.systems[kind]).filter(([field, value]) => !link.overridden[kind]?.[field] &&
      !(kind === "laser" && field === "enabled" && value === true && ship.systems.laser.enabled === false));
    if (!entries.length) continue;
    const fields = Object.fromEntries(entries);
    if (kind === "sensor" || kind === "deceiver") {
      const { groups, ...base } = ship.systems[kind];
      const settings = Commands.mergeMission(base, fields);
      if (kind === "sensor") {
        settings.policy ??= "coverage";
        settings.focusWidth = Math.min(settings.width, settings.focusWidth ?? .7);
      }
      const moduleIds = ship.inventory.filter(m => m.hp > 0 && link.hardware[kind].includes(m.id)).map(m => m.id);
      (result.systems ||= {})[kind] = { groups: [{ ...settings, id: `pattern-${kind}`, name: `Pattern ${kind}`, moduleIds }] };
    } else if (ship.inventory.every(m => m.type !== kind || m.hp <= 0 || link.hardware[kind].includes(m.id)))
    // A replacement or donated system must not inherit the slot's grant.
      (result.systems ||= {})[kind] = fields;
  }
  return result;
}
function view(ship) {
  const mark = ship.patternSlot;
  return mark && { instanceId: mark.instanceId, slot: { ...mark.slot, ...(mark.slot.path ? { path: mark.slot.path.slice() } : {}) },
    ...(mark.link ? { link: mark.link.status } : {}) };
}

function offered(w, ship) {
  if (!w.patterns || ship.patternSlot) return;
  const result = [], bubble = w.contactBubbles && Bubbles.groupFor(w.contactBubbles, ship.id);
  for (const row of w.patterns.instances) if (row.side === ship.side) for (const grant of row.links?.grants || []) {
    if (grant.issuerHull !== ship.id || grant.ended || w.contactBubbles &&
        !bubble?.members.some(i => w.contactBubbles.ids[i] === grant.recipient)) continue;
    const activeRecall = ship.patternDeparture?.instanceId === row.id && ship.patternDeparture.status === "recalling";
    const templates = activeRecall ? grant.allowedTemplateIds.slice() : grant.allowedTemplateIds.filter(id => id !== "recall");
    if (templates.length) result.push({ instanceId: row.id, path: grant.recipientPath.slice(), templates });
  }
  return result.length ? result : undefined;
}

function assertOffered(packet, directives) {
  const fail = (field, message) => {
    const code = "CAPTAIN_PATTERN_AUTHORITY", recovery = "Inspect ship facet:pattern and choose an offered path/template and current own cue.";
    throw Object.assign(new Error(message), { code, recovery, issues: [{ code, path: field, message, recovery }] });
  };
  if (packet.captainTask?.planning || packet.own.pattern || !packet.own.patternGrants?.length)
    fail("patternDirectives", "This review has no lead link authority.");
  try { Commands.validate(directives, Commands.command.properties.patternDirectives); }
  catch { fail("patternDirectives", "Use at most sixteen typed link directives."); }
  const seen = new Set();
  for (const [i, d] of directives.entries()) {
    const field = `patternDirectives[${i}]`, key = `${d.instanceId}:${pathKey(d.recipientPath)}:${streamFor(verbFor(d.template))}`;
    if (d.issuerHull !== packet.own.id || d.field !== undefined || seen.has(key) ||
        !packet.own.patternGrants.some(row => row.instanceId === d.instanceId &&
          pathKey(row.path) === pathKey(d.recipientPath) && row.templates.includes(d.template)))
      fail(field, "Choose one offered template per recipient field.");
    seen.add(key);
    if (d.template === "cue" ? !packet.contacts?.some(q => q.id === d.contactId && q.kind === "track" && !q.stale &&
        available(packet.own, q, packet.time)) : d.contactId !== undefined)
      fail(`${field}.contactId`, "Cue requires a current ranged contact delivered to this lead; omit it for other templates.");
  }
}

function directives(w, S, side, rows, { apply = false, captain = false, at = w.time } = {}) {
  const seen = new Set();
  for (const [i, d] of rows.entries()) {
    const fail = recovery => {
      const path = `patternDirectives[${i}]`, code = "PATTERN_LINK_AUTHORITY";
      throw Object.assign(new Error(recovery), { code: "INVALID_COMMAND", issues: [{ path, code, message: recovery, recovery }] });
    };
    const instance = w.patterns?.instances.find(row => row.id === d.instanceId && row.side === side);
    const revoke = d.template === "revoke", field = revoke ? d.field : streamFor(verbFor(d.template));
    const grants = instance?.links?.grants;
    const grant = grants?.find(g => g.issuerHull === d.issuerHull && pathKey(g.recipientPath) === pathKey(d.recipientPath) &&
      g.fieldMask.includes(field) && (revoke || g.allowedTemplateIds.includes(d.template)));
    if (!grant || grant.ended || seen.has(grant) || captain && revoke) {
      if (apply) continue;
      fail("Choose an active own grant and one matching template per field stream.");
    }
    seen.add(grant);
    if (!apply && (revoke !== (d.field !== undefined) || (d.template === "cue") !== (d.contactId !== undefined)))
      fail("Supply field only for revocation and an issuer-local contactId only for cue.");
    const issuer = w.ships.find(s => s.id === d.issuerHull && s.side === side);
    if (!live(issuer) || captain && (issuer.patternSlot || d.template === "recall" &&
        !(issuer.patternDeparture?.instanceId === instance.id && issuer.patternDeparture.status === "recalling"))) {
      if (apply) continue;
      fail("Choose a living commissioned issuer.");
    }
    if ((!apply || captain) && !revoke && w.contactBubbles &&
        !Bubbles.groupFor(w.contactBubbles, issuer.id)?.members.some(i => w.contactBubbles.ids[i] === grant.recipient)) {
      if (apply) continue;
      fail("The recipient is outside the issuer's contact bubble. Rejoin it or give the recipient direct commander orders.");
    }
    let operand = revoke ? { field } : undefined;
    if (d.template === "cue") {
      const raw = Fleet.contactOf(issuer, d.contactId);
      const q = raw && Fleet.deliveredContact(issuer, raw), p = sample(issuer, q, at, Combat.trackScratch(), 180, Infinity);
      const co = instance.links.coordinators.find(row => row.issuer === issuer.id);
      const angle = co && poseAngle(S, w, issuer, co.frame, co.inputs, at);
      if (!p || angle == null) {
        if (apply) continue;
        fail("Choose a current ranged contact delivered to the issuer and a formation with a valid frame.");
      }
      const dt = at - p.epoch;
      operand = { contactId: q.id, observationId: observationId(q), observedAt: Fleet.observationEpoch(q), sigmaKm: p.positionSigma,
        boundaryKm: boundary(co.zone, p.x + (p.vx || 0) * dt - issuer.x, p.y + (p.vy || 0) * dt - issuer.y,
          Math.cos(angle), Math.sin(angle)) };
    }
    if (apply) {
      Fleet.settleBubbles(w);
      if (queue(w, grant, d.template, at, at + d.ttlSeconds, operand, !captain && d.template === "recall")) grant.manualUntil = at + d.ttlSeconds;
      if (revoke) grant.ended = true;
    }
  }
}

const commander = (w, S, side, rows, apply) => directives(w, S, side, rows, { apply });
module.exports = { FORMAT, pin, install, prepare, apply, posture, commanderOverride, restrict, view, commander,
  offered, assertOffered, directives, templateStream: id => streamFor(verbFor(id)) };
