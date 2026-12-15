"use strict";
// Survey triangulation, spectral sensing, finite exposure, and evidence delivery. Extracted from system-core.js.
function create(ctx, shared) {
  const {
    Bubbles, Combat, ContactTargeting, Fleet, ORDINARY_RELIC_HISTORY_POLICY, Physical,
    RULES, SENSOR, SIDES, Space, Spectral, TAU, bodyPose, clone,
    matchLaw, modelBody, moduleCount, normalNoise, ownTrailSeconds, planningSideByWorld,
    scheduleKey, sensingBodyPose, sensingSources,
  } = shared;
const strategicTrajectories = new WeakMap();
function sameKinematics(a, b) {
  return Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.vx, b.vx) && Object.is(a.vy, b.vy) &&
    a.time === b.time && a.layer === b.layer && a.segment === b.segment;
}
function strategicHull(w, history) {
  if (!Array.isArray(history) || !history.length) return null;
  const length = history.length, tail = history[length - 1], groupId = tail?.groupId, hull = w.history?.[groupId];
  if (!Array.isArray(hull) || hull.length !== length) return null;
  const hullTail = hull[length - 1];
  let known = strategicTrajectories.get(history);
  if (known?.hull !== hull || known.tail !== tail || known.hullTail !== hullTail) {
    if (!sameKinematics(history[0], hull[0]) || !sameKinematics(tail, hullTail)) return null;
    // Restored and externally supplied histories have no in-memory writer cursor.
    let rows = 0;
    for (let i = length - 1; i >= 0; i--) {
      if (history[i].groupId !== groupId || !sameKinematics(history[i], hull[i])) break;
      rows++;
    }
    known = { hull, hullTail, tail, rows };
    strategicTrajectories.set(history, known);
  }
  // A transferred or differently trimmed prefix can still contain an older
  // visible span. Only a complete aligned grid can share the hull's selection.
  return known.rows >= length && sameKinematics(history[0], hull[0]) ? hull : null;
}
function strategicSample(w, history, receiver, at, poses) {
  const hull = strategicHull(w, history);
  if (hull) {
    let pose = poses.get(hull);
    if (pose === undefined) {
      pose = Combat.retardedSample(hull, receiver, at, RULES.lightSpeed, true);
      poses.set(hull, pose);
    }
    if (pose === null) return null;
    const row = history[pose.rowIndex];
    if (row) return { ...row, time: pose.epoch, x: pose.x, y: pose.y, vx: pose.vx, vy: pose.vy,
      epoch: pose.epoch, delay: pose.delay, residual: pose.residual };
  }
  return ctx.causalSample(w, history, receiver, at);
}
function remember(w, onlyShip = null, stateOnly = false) {
  const cache = new Map(), owned = [];
  for (const side of SIDES) {
    const list = w.intel?.[side]?.contacts;
    if (list && !ctx.receiverCaches.has(list)) { ctx.receiverCaches.set(list, cache); owned.push(list); }
  }
  try {
  const RULES = ctx.rulesFor(w);
  const interceptContext = ctx.interceptAPI(w);
  const radius = stateOnly ? Infinity : Math.max(RULES.outerRadius, ...w.ships.map(s => Math.hypot(s.x, s.y) / Space.scale(Space.layer(s))));
  const minimum = w.time - Math.max(180, radius * 4 / RULES.lightSpeed + 60);
  const planningSide = planningSideByWorld.get(w), law = matchLaw().spectralLaw;
  const moduleHistory = w.moduleHistory ||= {};
  let allocationFrame = ctx.sourceAllocations.get(moduleHistory);
  if (!allocationFrame) ctx.sourceAllocations.set(moduleHistory, allocationFrame = { sources: new Map(), revision: 0 });
  const { sources: cloakSources } = allocationFrame;
  const revision = ++allocationFrame.revision;
  for (const ship of onlyShip ? [onlyShip] : w.ships) {
    if (!ship.inventory.length || !onlyShip && planningSide !== undefined && ship.side !== planningSide) continue;
    const operating = ship.inventory.filter(m => m.type === "capture" && m.hp > 0 && m.captureState?.extraction?.active);
    const history = w.history[ship.id] ||= [];
    const usesContacts = ship.flight.mode === "sequence" ?
      ship.flight.legs.some(ctx.navigationUsesContacts) : ctx.navigationUsesContacts(ship.flight);
    const contacts = usesContacts ?
      ctx.guidanceContacts(w, ship) : w.intel[ship.side].contacts;
    const body = modelBody(ship), force = ctx.navigation(ship, ship.flight, w.bodies, w.time,
      contacts, captureIntel(w, ship).fix, interceptContext);
    // Drive brightness is proportional to produced thrust (1.5x at full emergency power).
    const throttle = Physical.driveThrottle(Math.hypot(force.x, force.y), moduleCount(ship, "drive"));
    const snapshot = { time: w.time, layer: Space.layer(ship), segment: ship.layerSegment ?? 0, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, alive: ship.alive,
      sensors: groups(ship, "sensor", w.time, w.intel[ship.side].contacts, w.bodies, w.ships, false, body),
      sensorPrograms: groups(ship, "sensor", w.time, w.intel[ship.side].contacts, w.bodies, w.ships, true, body),
      effects: groups(ship, "deceiver", w.time, w.intel[ship.side].contacts, w.bodies, w.ships, false, body),
      operation: operating.length ? { bodyId: operating[0].captureState.extraction.bodyId } : null,
      signature: (operating.length ? RULES.extractionStrength : ship.signature ?? .3) + moduleCount(ship, "drive") * SENSOR.warmSignature * throttle +
        (Combat.shieldRaisedAt(body, w.time) ? moduleCount(ship, "shield") * SENSOR.shieldBrightness : 0) };
    let allocation = ctx.sourceAllocations.get(ship);
    if (!allocation) ctx.sourceAllocations.set(ship, allocation = Spectral.cloakSource());
    allocation.id = ship.id; allocation.side = ship.side; allocation.layer = snapshot.layer; allocation.alive = ship.alive;
    allocation.revision = revision;
    Spectral.stageCloakGroups(allocation, snapshot.effects); allocation.sensors = snapshot.sensors;
    allocation.bands.fill(0); cloakSources.set(ship.id, allocation);
    const hullTail = history.at(-1);
    const replaceHull = hullTail?.time === w.time && hullTail.segment === snapshot.segment;
    if (replaceHull) history[history.length - 1] = snapshot;
    else history.push(snapshot);
    for (const m of ship.inventory) {
      const emitted = { ...snapshot, groupId: ship.id, side: ship.side,
        alive: ship.alive && m.hp > 0,
        operation: operating.includes(m) ? { bodyId: m.captureState.extraction.bodyId } : null,
        signature: m.hp > 0 ? m.coldSignature ?? .3 / ship.inventory.length : 0,
        sensors: m.type === "sensor" && m.hp > 0 ? snapshot.sensors.filter(g => !g.moduleIds || g.moduleIds.includes(m.id)).map(g => ({ ...g, count: 1 })) : [],
        effects: m.type === "deceiver" && m.hp > 0 ? snapshot.effects.filter(g => !g.moduleIds || g.moduleIds.includes(m.id)).map(g =>
          ({ ...g, ...(g.effect === "displace" ? { groupCount: g.count } : {}), count: 1 })) : [] };
      delete emitted.sensorPrograms;
      if (operating.includes(m)) emitted.signature += RULES.extractionStrength / operating.length;
      if (m.hp > 0 && m.type === "drive") emitted.signature += SENSOR.warmSignature * throttle;
      if (m.hp > 0 && m.type === "shield" && Combat.shieldRaisedAt({ ...body, moduleActuator: true,
        orders: { ...body.orders, laser: m.syncedLaserMission || body.orders.laser, shield: m.mission || body.orders.shield } }, w.time, "signature")) emitted.signature += SENSOR.shieldBrightness;
      {
        // Rules v18: every module emits in its own kind's band. The band is
        // immutable hardware identity; cross-section feeds active reflections.
        emitted.band = Spectral.bandOf(m.type);
        emitted.crossSection = Spectral.moduleCrossSection(m.hp);
        if (m.hp > 0 && m.type === "laser" && (m.mission || m.syncedLaserMission || body.orders.laser)?.enabled)
          emitted.signature += Spectral.ACTIVITY.laserEnabled;
        if (m.hp > 0 && m.type === "deceiver" && emitted.effects.some(g => g.effect && g.effect !== "none"))
          emitted.signature += Spectral.ACTIVITY.deceiverTasked;
        if (emitted.alive && emitted.band >= 0) allocation.bands[emitted.band] += emitted.signature;
      }
      const timeline = moduleHistory[m.id] ||= [];
      const tail = timeline.at(-1);
      const replace = tail?.time === w.time && tail.groupId === ship.id &&
        tail.segment === emitted.segment && tail.layer === emitted.layer;
      if (w.mode !== "tactical" && w.signalPropagation !== "instant-v1") {
        const known = strategicTrajectories.get(timeline);
        const aligned = known?.hull === history && known.tail === tail && known.hullTail === hullTail &&
          replace === replaceHull;
        const rows = aligned ? Math.min(known.rows, timeline.length) + Number(!replace) : 1;
        if (known) {
          known.hull = history; known.hullTail = snapshot; known.tail = emitted; known.rows = rows;
        }
        else strategicTrajectories.set(timeline, { hull: history, hullTail: snapshot, tail: emitted, rows });
      }
      if (replace) timeline[timeline.length - 1] = emitted;
      else timeline.push(emitted);
      while (timeline.length > 2 && timeline[1].time < minimum) timeline.shift();
    }
    // A seal can change pointing at this epoch, but not the aperture that already received.
    if (replaceHull && hullTail.activeReceivers) snapshot.activeReceivers = hullTail.activeReceivers;
    if (onlyShip) break;
    while (history.length > 2 && history[1].time < minimum) history.shift();
    const retired = w.exposureSchedulePrefixes?.[ship.id];
    if (retired) retired.minimum = Math.max(retired.minimum, minimum);
  }
  if (!onlyShip) for (const source of cloakSources.values()) if (source.revision !== revision) cloakSources.delete(source.id);
  Spectral.allocateSources(cloakSources, SENSOR.sensorPower, law);
  for (const source of cloakSources.values()) {
    if (onlyShip && source.id !== onlyShip.id) continue;
    const tasks = w.history[source.id].at(-1).effects;
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i], row = source.groups[i];
      if (!Spectral.automatic(task)) continue;
      task.autoLoads = row.autoLoads; task.autoShare = row.autoShare;
      for (const id of task.moduleIds) {
        const point = moduleHistory[id]?.at(-1);
        const effect = point?.effects.find(g => g.id === task.id);
        if (effect) { effect.autoLoads = row.autoLoads; effect.autoShare = row.autoShare; }
      }
    }
  }
  if (onlyShip) return;
  for (const objective of ctx.relics(w)) {
    const history = w.relics ? objective.history ||= [] : w.relicHistory;
    const previous = history.at(-1);
    const relic = { ...ctx.relicPose(w, w.time, objective), layer: 0, time: w.time,
      alive: !["extracted", "lost"].includes(objective.kind), anchored: objective.kind === "body", bodyId: objective.bodyId,
      ...(previous?.historyPolicy === ORDINARY_RELIC_HISTORY_POLICY ? {
        historyPolicy: ORDINARY_RELIC_HISTORY_POLICY, segment: previous.segment, phase: objective.kind,
        limit: previous.time === w.time ? previous.limit : "sample" } : {}) };
    if (history.at(-1)?.time === w.time) history[history.length - 1] = relic;
    else history.push(relic);
    while (history.length > 2 && history[1].time < minimum) history.shift();
  }
  } finally { for (let i = 0; i < owned.length; i++) ctx.receiverCaches.delete(owned[i]); }
}
function trimSystemHistories(w) {
  Fleet.trimSurveyBearings(w);
  const trailFrom = w.time - ownTrailSeconds;
  const firstFlash = { a: w.time, b: w.time };
  for (const event of w.emissionEvents || []) {
    if (event.side !== "a") firstFlash.a = Math.min(firstFlash.a, event.time);
    if (event.side !== "b") firstFlash.b = Math.min(firstFlash.b, event.time);
  }
  for (const ship of w.ships) {
    const history = w.history[ship.id];
    // Nothing emitted after this boundary can expose an earlier receiver pose.
    const from = Math.min(trailFrom, Math.max(firstFlash[ship.side], w.emissionExposureThrough?.[ship.id] ?? -Infinity));
    let prefix = w.exposureSchedulePrefixes?.[ship.id], cut = 0;
    if (prefix) {
      for (const [key, { through }] of Object.entries(prefix.schedules))
        if (through < prefix.minimum) delete prefix.schedules[key];
    }
    // Keep an interpolation predecessor and both limits at a shared epoch.
    while (history && cut + 2 < history.length && history[cut + 1].time < from) cut++;
    while (cut > 0 && history[cut - 1].time === history[cut].time) cut--;
    for (let i = 0; i < cut; i++) {
      const point = history[i];
      for (const g of point.sensorPrograms || point.sensors || []) {
        if (!g.schedule) continue;
        // The exposure integrator used every retained schedule to partition windows.
        // Preserve that quadrature without retaining unrelated receiver poses.
        prefix ||= (w.exposureSchedulePrefixes ||= {})[ship.id] = { minimum: -Infinity, schedules: {} };
        prefix.schedules[scheduleKey(g.schedule)] = { schedule: g.schedule, through: history[i + 1].time };
      }
    }
    if (cut) history.splice(0, cut);
    if (prefix && !Object.keys(prefix.schedules).length) delete w.exposureSchedulePrefixes[ship.id];
  }
}
function blocked(w, from, to, time, ignoredId) {
  if (!Space.sameLayer(from, to)) return true;
  if (Space.layer(from) !== 0) return false;
  for (const b of w.bodies) {
    if (b.id === ignoredId) continue;
    const p = sensingBodyPose(w, b.id, time);
    if (Combat.sweptCircle(from, to, p, p, b.radius) !== null) return true;
  }
  return false;
}
function sweepCoverage(w, ship, contact, position, contacts, lastSweepAt = -Infinity) {
  const history = w.history[ship.id], now = history?.at(-1);
  if (now?.time !== w.time || !now.sensors?.some(g => g.active === true)) return;
  const evidenceEpoch = Fleet.contactSupportAt(contact), tactical = w.mode === "tactical";
  const lightSpeed = ctx.rulesFor(w).lightSpeed, law = matchLaw().spectralLaw;
  const dt = w.time - position.epoch;
  const x = position.x + (position.vx ?? 0) * dt, y = position.y + (position.vy ?? 0) * dt;
  const sigma = position.positionSigma;
  if (![x, y, sigma].every(Number.isFinite) || sigma < 0) return;
  const dx = x - ship.x, dy = y - ship.y, d = Math.hypot(dx, dy), angle = Math.atan2(dy, dx);
  const delay = 2 * d / lightSpeed + SENSOR.processingLatency;
  if (w.time - evidenceEpoch <= Math.max(5, delay)) return;
  const point = { x, y, layer: ship.layer };
  if (blocked(w, ship, point, w.time)) return;
  let best;
  for (const g of now.sensors) {
    if (g.active !== true) continue;
    const offAxis = Math.abs(ctx.wrap(angle - g.heading));
    if (offAxis > g.width / 2) continue;
    let jam = 0, lastNoiseAt = -Infinity;
    for (const id in contacts) {
      const q = contacts[id], measured = q.measurement ?? q._measurement ?? q;
      if ((measured.originReceiverId ?? measured.sourceId ?? q.sourceId) !== ship.id ||
          q.channel !== "targeter" || !Number.isFinite(measured.measuredNoise) ||
          measured.sensorModuleIds?.length && !measured.sensorModuleIds.some(id => g.moduleIds.includes(id)) ||
          !(measured.receivedAt > lastNoiseAt)) continue;
      lastNoiseAt = measured.receivedAt;
      jam = Math.max(0, measured.measuredNoise - 1);
    }
    const r = Spectral.activeRange({ crossSection: law.moduleCrossSection, txWidth: g.width, rxWidth: g.width,
      transmitters: g.count, count: g.count, duty: g.schedule?.duty ?? 1, jam,
      signalScale: SENSOR.signalScale, minSNR: SENSOR.minSNR }, law);
    if (d > r) continue;
    const coversRegion = d + 2 * sigma <= r && offAxis + Math.atan2(2 * sigma, Math.max(1, d)) <= g.width / 2;
    // A current pointing solution alone says nothing about light already received.
    // Look for an actual earlier active scan, old enough for its return to have processed.
    for (let i = history.length - 2; i >= 0; i--) {
      const scan = history[i];
      if (scan.time <= Math.max(evidenceEpoch, lastSweepAt) || scan.segment !== now.segment) break;
      if (scan.layer !== now.layer || scan.time > w.time - (tactical ? delay : SENSOR.processingLatency)) continue;
      const prior = (tactical ? scan.sensors : scan.activeReceivers)?.find(task =>
        task.active === true && task.id === g.id && task.count === g.count && task.width === g.width &&
        (task.schedule?.duty ?? 1) === (g.schedule?.duty ?? 1));
      if (!prior) continue;
      const elapsed = scan.time - w.time;
      point.x = x + (position.vx ?? 0) * elapsed;
      point.y = y + (position.vy ?? 0) * elapsed;
      const sx = point.x - scan.x, sy = point.y - scan.y, range = Math.hypot(sx, sy);
      if (range > r || tactical && scan.time + 2 * range / lightSpeed + SENSOR.processingLatency > w.time) continue;
      const edge = Math.abs(ctx.wrap(Math.atan2(sy, sx) - prior.heading));
      if (edge > prior.width / 2 || blocked(w, scan, point, scan.time)) continue;
      let transmitRegion = true;
      if (!tactical && w.signalPropagation !== "instant-v1") {
        const bounceAt = scan.time - range / lightSpeed;
        point.x -= (position.vx ?? 0) * (scan.time - bounceAt);
        point.y -= (position.vy ?? 0) * (scan.time - bounceAt);
        const tx = Combat.retardedSample(history, point, bounceAt, lightSpeed);
        if (!tx || !tx.alive || tx.segment !== scan.segment || tx.epoch <= evidenceEpoch) continue;
        const task = tx.sensors?.find(task => task.active === true && task.id === prior.id &&
          task.count === prior.count && task.width === prior.width);
        if (!task || !Combat.scheduleOn(task.schedule, tx.epoch)) continue;
        const x = point.x - tx.x, y = point.y - tx.y, txRange = Math.hypot(x, y);
        const edge = Math.abs(ctx.wrap(Math.atan2(y, x) - task.heading));
        if (txRange > r || edge > task.width / 2 || blocked(w, tx, point, tx.epoch)) continue;
        transmitRegion = txRange + 2 * sigma <= r &&
          edge + Math.atan2(2 * sigma, Math.max(1, txRange)) <= task.width / 2;
      }
      const region = coversRegion && transmitRegion && range + 2 * sigma <= r &&
        edge + Math.atan2(2 * sigma, Math.max(1, range)) <= prior.width / 2;
      best = { at: w.time, observerId: ship.id, rangeKm: Math.round(d), activeRangeKm: Math.round(r),
        coverage: region ? "region" : "center" };
      if (region) return best;
      break;
    }
  }
  return best;
}
function publicBodyTarget(bodies, id, time) {
  return bodies.some(b => b.id === id) ? { id, ...bodyPose(bodies, id, time), layer: 0, epoch: time } : null;
}
const autoPointingPrediction = Combat.trackScratch(), groupPointingScratch = {};
function systemPointing(ship, part, time, contacts = [], bodies = [], allies = [], out) {
  part = ContactTargeting.withPinFallback(part, time, part === ship.systems?.sensor ? "sensor" : undefined);
  if (part.mode === "fixed" || part.mode === "off")
    return Combat.pointingSolution(ship, part, [], time, [], undefined, out);
  if (ship.contactBubbleVersion === 20 && part.mode === "auto" && !part.targetId) {
    const layer = ship.layer ?? 0, raw = Fleet.contactsOf(ship);
    let best;
    for (const id in raw) {
      const q = raw[id];
      if (ContactTargeting.preferAutoTrack(q, best, layer, time)) best = q;
    }
    const bubble = ContactTargeting.isBubbleScoped(contacts);
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if ((!bubble && q.ownerId !== ship.id) || !ContactTargeting.preferAutoTrack(q, best, layer, time)) continue;
      const r = raw?.[q.id];
      if (!r || r.mergedInto || r.supersededBy || Combat.contactEvidenceEpoch(q) > Combat.contactEvidenceEpoch(r)) best = q;
    }
    return ContactTargeting.pointAt(ship, part, best, time, out, Fleet.playerContactState, autoPointingPrediction);
  }
  const local = ctx.receiverCombatContacts(ship, contacts, time);
  const friendlyMap = part.targetId ? Fleet.friendliesOf(ship) : null;
  const friendly = part.targetId ? (Object.keys(friendlyMap || {}).length ? Object.values(friendlyMap) :
    allies.filter(s => s.side === ship.side && s.id !== ship.id)) : [];
  return Combat.pointingSolution(ship, part, local, time, friendly,
    (receiver, id, at) => Space.layer(receiver) === 0 ? publicBodyTarget(bodies, id, at) : null,
    out, Fleet.playerContactState);
}
function groupValueEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!groupValueEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !groupValueEqual(a[k], b[k])) return false;
  }
  return true;
}
function sameGroupKey(a, b) {
  if (a.mode !== b.mode || a.heading !== b.heading || a.width !== b.width || a.active !== b.active ||
      a.effect !== b.effect || a.signalTargetId !== b.signalTargetId || a.bodyId !== b.bodyId ||
      a.bearingOffset !== b.bearingOffset) return false;
  if (!groupValueEqual(a.schedule, b.schedule)) return false;
  const aHasBands = a.concealBands !== undefined || a.projectBands !== undefined;
  const bHasBands = b.concealBands !== undefined || b.projectBands !== undefined;
  if (aHasBands !== bHasBands) return false;
  if (aHasBands && (!groupValueEqual(a.concealBands ?? null, b.concealBands ?? null) ||
      !groupValueEqual(a.projectBands ?? null, b.projectBands ?? null))) return false;
  if ((a.allocation !== undefined) !== (b.allocation !== undefined)) return false;
  if (a.allocation !== undefined && !groupValueEqual(a.allocation, b.allocation)) return false;
  return true;
}
function groups(ship, type, time, contacts = [], bodies = [], allies = [], includeInactive = false, body = modelBody(ship)) {
  const raw = Combat.taskGroups(body, type);
  if (!raw.length) return [];
  const cache = ctx.receiverCaches.get(contacts);
  if (cache) {
    let byLayer = cache.get(contacts);
    if (!byLayer) cache.set(contacts, byLayer = new Map());
    const lKey = `layer:${ship.layer ?? 0}`;
    let filtered = byLayer.get(lKey);
    if (!filtered) {
      filtered = ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => Space.sameLayer(ship, c)));
      byLayer.set(lKey, filtered);
      ctx.receiverCaches.set(filtered, cache);
    }
    contacts = filtered;
  } else {
    contacts = ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => Space.sameLayer(ship, c)));
  }
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const group = type === "sensor" ? ContactTargeting.withPinFallback(raw[i], time, type) : raw[i];
    const count = Combat.groupStrength(body, group);
    if (!count || group.mode === "off" || group.enabled === false || !includeInactive && !Combat.scheduleOn(group.schedule, time)) continue;
    const g = { ...group, count };
    const aim = systemPointing(ship, g, time, contacts, bodies, allies, groupPointingScratch);
    g.heading = aim.heading; g.width = aim.width;
    if (aim.target && g.mode === "auto" && !g.targetId) g.width = Math.min(g.width, g.focusWidth || 0.7);
    let existing = null;
    for (let j = 0; j < result.length; j++) {
      if (sameGroupKey(result[j], g)) { existing = result[j]; break; }
    }
    if (existing) {
      existing.count += count;
      existing.moduleIds = [...(existing.moduleIds || []), ...(g.moduleIds || [])];
    } else result.push(g);
  }
  return result;
}
// Rules v18: one deception field per receiver aperture. Jam is 1/r², weighted
// by the jammer's window gain and the receiver window (in-window ×G_rx, sidelobe
// ×1; spectral-law jamAt), up to the receiver's jam ceiling (close-range
// burn-through). Each jamming signal's share is kept for home-on-jam.
// Conceal/project tasks load bands of their protected hull, finished into
// T_b/p_b tables so each ray costs a lookup (no per-ray signal rescans).
function spectralField(receiver, aperture, signals, law = Spectral.LAW) {
  let jam = 0;
  const targets = new Map(), jamShares = new Map();
  for (const signal of signals) {
    if (!signal?.alive || signal.side === receiver.side || !signal.effects?.length) continue;
    const bearing = Math.atan2(receiver.y - signal.y, receiver.x - signal.x);
    for (const g of signal.effects) {
      if (Math.abs(ctx.wrap(bearing - g.heading)) > g.width / 2) continue;
      if (g.effect === "jam") {
        const share = Spectral.jamAt(g.count, Math.hypot(receiver.x - signal.x, receiver.y - signal.y), {
          jamPower: SENSOR.jamPower, signalScale: SENSOR.signalScale, jammerWidth: g.width, rxWidth: aperture.width,
          inWindow: Math.abs(ctx.wrap(bearing + Math.PI - aperture.heading)) <= aperture.width / 2 });
        jam += share; jamShares.set(signal, (jamShares.get(signal) || 0) + share);
        continue;
      }
      if (g.effect !== "conceal" && g.effect !== "displace") continue;
      const id = Spectral.signalTarget(g, signal.groupId);
      let target = targets.get(id);
      if (!target) targets.set(id, target = Spectral.fieldTarget());
      if (g.effect === "displace") target.displace += Spectral.taskDisplacement(g, aperture.width, SENSOR.displacement, law);
      else Spectral.addConcealTask(target, g, law);
    }
  }
  for (const target of targets.values()) Spectral.finishTarget(target, aperture.width, law);
  return { jam: Spectral.jamNoise(jam, law), jamTotal: jam, jamShares, targets, projected: new Set() };
}
// v18 module ray (passive and active share it). Emission sits in the module's
// band and is concealable; jam is not. Active returns add a spectrum-free,
// unconcealable round-trip echo: `illumination` is the summed transmitter
// illumination Σ G_tx·(R_a/R_tx)² at the scatterer (0/false for passive),
// re-radiated over R_rx = range. Projected bands attach once per hull per aperture.
function spectralRay(signal, angle, range, field, aperture, illumination) {
  const target = signal.operation || signal.emissionKind === "warhead" ? null : field.targets.get(signal.groupId);
  const bias = illumination ? 0 : Spectral.displacementBias(target?.displace);
  if (Math.abs(ctx.wrap(angle - aperture.heading)) > aperture.width / 2 ||
    Math.abs(ctx.wrap(angle + bias - aperture.heading)) > aperture.width / 2) return null;
  const band = signal.transient ? Spectral.emissionBand(signal.emissionKind) : signal.band;
  let jam = 0, activeOut = 0;
  for (const e of signal.effects || []) if (e.effect === "jam" && Math.abs(ctx.wrap(angle + Math.PI - e.heading)) <= e.width / 2)
    jam += Spectral.jamEmission(e.count, e.width, SENSOR.jamPower);
  for (const s of signal.sensors || []) if (s.active && Math.abs(ctx.wrap(angle + Math.PI - s.heading)) <= s.width / 2)
    activeOut += s.count * Spectral.activeEmission(s.width, SENSOR.sensorPower);
  const inverse = 1 / Math.max(1, range ** 2), transmission = target?.T ? target.T[band] : 1;
  const ray = { power: 0, bearing: ctx.wrap(angle + bias), epoch: signal.epoch, signal, range, transmit: null,
    jamShare: field.jamShares?.get(signal) || 0, activeShare: activeOut * transmission * inverse };
  ray.power = Spectral.emitRay(ray, band, signal.signature + activeOut, transmission, jam, inverse);
  if (target?.P && !field.projected.has(signal.groupId)) {
    field.projected.add(signal.groupId);
    ray.power += Spectral.projectRay(ray, target, inverse);
  }
  if (illumination) ray.power += ray.echo = Spectral.echo(signal.crossSection || 0, illumination, range);
  return ray;
}
function appendPhantomRays(signal, angle, range, aperture, rays, law) {
  for (const g of signal.effects) {
    if (g.effect !== "project" || Math.abs(ctx.wrap(angle + Math.PI - g.heading)) > g.width / 2) continue;
    const bearing = ctx.wrap(angle + (g.bearingOffset ?? law.projectOffset));
    if (Math.abs(ctx.wrap(bearing - aperture.heading)) > aperture.width / 2) continue;
    const bands = g.projectBands ?? law.defaultProject, load = Spectral.taskLoad(g.count, g.width, bands.length);
    const inverse = 1 / Math.max(1, range ** 2);
    for (const kind of bands) {
      const band = Spectral.bandOf(kind), power = Spectral.phantomRay(band, load, inverse, law);
      if (power > 0) (rays ||= []).push({ power, band, bandPower: power, bearing, epoch: signal.epoch, range,
        signal, transmit: null, jamShare: 0, activeShare: 0 });
    }
  }
  return rays;
}
function solve(matrix, vector) {
  return Combat.solveBearingNormal(matrix, vector);
}
function bodySurveyStats(matches, rules) {
  let information = 0, spectralChi = 0, bestBearingResolution = Infinity;
  const clocks = new Map();
  for (const { e, resolution } of matches) {
    const key = `${e.observerId}:${e.apertureId || ""}`, previous = clocks.get(key) ?? e.receivedAt;
    const dt = Math.max(0, Math.min(15, e.receivedAt - previous)); clocks.set(key, e.receivedAt);
    information += dt * Math.min(1, (rules.surveyResolution / Math.max(1, resolution)) ** 2);
    spectralChi += ((e.spectrum || 0) / (e.spectrumSigma || 1)) ** 2;
    bestBearingResolution = Math.min(bestBearingResolution, resolution);
  }
  const span = matches.length ? matches.at(-1).e.receivedAt - matches[0].e.receivedAt : 0;
  return { information, span, consistency: spectralChi / Math.max(1, matches.length),
    confidence: Math.min(1, information / rules.surveyDwell, span / rules.surveyDwell),
    bestBearingResolution: matches.length ? bestBearingResolution : null };
}
const surveyBaselines = new WeakMap(), surveyGeometry = new WeakMap();
const anchoredInputs = new WeakMap(), mobileFits = new WeakMap(), mobileInputs = new WeakMap();
const mobileOriginals = new WeakMap(), mobileRayGeometry = new WeakMap(), settlementSurveys = new WeakMap();
const sameRays = (a, b) => a?.length === b.length && b.every((ray, i) => a[i] === ray);
function copySurveyState(intel, borrowTrackletRays = false) {
  for (const key of ["anchored", "mobile"]) {
    const old = intel[key];
    if (!old) continue;
    const channel = intel[key] = Object.isFrozen(old) ? { ...old } : old;
    if (channel !== old && surveyBaselines.has(old)) surveyBaselines.set(channel, surveyBaselines.get(old));
    if (key !== "mobile") continue;
    if (channel.originals && Object.isFrozen(channel.originals)) channel.originals = { ...channel.originals };
    if (!borrowTrackletRays && channel.tracklets && Object.isFrozen(channel.tracklets))
      channel.tracklets = channel.tracklets.map(tracklet => ({ ...tracklet, rays: tracklet.rays.slice() }));
    if (channel.tracks && Object.isFrozen(channel.tracks)) channel.tracks = channel.tracks.map(track => ({ ...track }));
  }
  for (const key of ["bodyEvidence", "localSites", "securedSites"])
    if (intel[key] && Object.isFrozen(intel[key])) intel[key] = { ...intel[key] };
}
function freezeSurveyState(intel) {
  for (const key of ["anchored", "mobile", "bodyEvidence", "localSites", "securedSites"]) {
    const container = intel[key];
    if (!container) continue;
    for (const field of Object.keys(container)) if (key !== "mobile" || field !== "originals")
      Fleet.storeRecord(container[field]);
  }
}
function replaceSiteEvidence(intel, field, bodyId, changes) {
  const prior = intel[field][bodyId];
  if (Object.isFrozen(intel[field])) intel[field] = { ...intel[field] };
  intel[field][bodyId] = Fleet.storeRecord({ ...prior, ...changes });
}
function surveyBaseline(intel, evidence) {
  let cached = intel && surveyBaselines.get(intel);
  const retained = intel && new Set(evidence);
  if (!cached || !retained.has(cached.a) || !retained.has(cached.b)) {
    const points = evidence.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const lower = [], upper = [];
    for (const p of points) {
      while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop();
      lower.push(p);
    }
    for (let i = points.length - 1; i >= 0; i--) {
      const p = points[i];
      while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    const hull = lower.concat(upper);
    cached = { rows: retained, a: evidence[0], b: evidence[0], squared: 0 };
    const consider = (a, b) => {
      const squared = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (squared > cached.squared) Object.assign(cached, { a, b, squared });
    };
    let j = 1;
    for (let i = 0; i < hull.length; i++) {
      const next = (i + 1) % hull.length;
      while (cross(hull[i], hull[next], hull[(j + 1) % hull.length]) >
          cross(hull[i], hull[next], hull[j % hull.length])) j = (j + 1) % hull.length;
      consider(hull[i], hull[j % hull.length]); consider(hull[next], hull[j % hull.length]);
    }
    if (intel) surveyBaselines.set(intel, cached);
  } else {
    for (const a of evidence) if (!cached.rows.has(a)) for (const b of evidence) {
      const squared = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (squared > cached.squared) Object.assign(cached, { a, b, squared });
    }
    cached.rows = retained;
  }
  return Math.sqrt(cached.squared);
}
function surveyMatch(w, body, e) {
  let policies = surveyGeometry.get(w.bodies);
  if (!policies) surveyGeometry.set(w.bodies, policies = { finite: new WeakMap(), instant: new WeakMap() });
  const geometry = w.signalPropagation === "instant-v1" ? policies.instant : policies.finite;
  let matches = geometry.get(e);
  if (!matches) geometry.set(e, matches = new Map());
  if (matches.has(body.id)) return matches.get(body.id);
  let t = e.receivedAt;
  if (w.signalPropagation !== "instant-v1") for (let i = 0; i < 3; i++) {
    const p = sensingBodyPose(w, body.id, t);
    t = e.receivedAt - Math.hypot(p.x - e.x, p.y - e.y) / RULES.lightSpeed;
  }
  const p = sensingBodyPose(w, body.id, t), angle = Math.atan2(p.y - e.y, p.x - e.x);
  const chi = (ctx.wrap(angle - e.bearing) / e.sigma) ** 2;
  const match = chi < 9 && !blocked(w, e, p, e.receivedAt, body.id) ?
    { e, chi, emissionAt: t, resolution: Math.hypot(p.x - e.x, p.y - e.y) * e.sigma } : null;
  matches.set(body.id, match);
  return match;
}
function triangulateEvidence(w, side, intel, anchored, announce = true, reconsiderLocalSearch = false, context = {},
  evidence = intel.bearings.filter(r => Fleet.surveyRayLive(context.at ?? w.time, r.receivedAt)), settlementOnly = false) {
  const RULES = ctx.rulesFor(w);
  const at = context.at ?? w.time, sourceIntel = context.intel ?? w.intel[side];
  intel.identification = { status: "need-bearings", observations: evidence.length, requiredObservations: 2,
    baseline: 0, requiredBaseline: RULES.triangulationBaseline, updatedAt: at };
  if (evidence.length < 2) return;
  const baseline = settlementOnly ? 0 : surveyBaseline(context.transientFit ? null : intel, evidence);
  intel.identification.baseline = baseline;
  const recent = evidence.slice(-512);
  if (anchored) {
    const candidateMatches = new Map();
    const candidates = w.bodies.map(body => {
      let matches = [];
      for (const e of recent) {
        const match = surveyMatch(w, body, e);
        if (match) matches.push(match);
      }
      const prior = !reconsiderLocalSearch && localSecured(sourceIntel, body.id);
      if (prior) {
        const fresh = matches.filter(match => match.emissionAt > prior.acquiredAt);
        const stats = bodySurveyStats(fresh, RULES);
        if (stats.confidence >= 1 && stats.consistency <= 4) {
          replaceSiteEvidence(sourceIntel, "securedSites", body.id,
            { supersededAt: fresh.at(-1).e.receivedAt, supersededBy: "fresh-post-result-survey" });
          matches = fresh;
        }
      }
      const { information, consistency, span, confidence, bestBearingResolution } = bodySurveyStats(matches, RULES);
      candidateMatches.set(body.id, matches);
      const localResult = !reconsiderLocalSearch && localEmpty(sourceIntel, body.id);
      const secured = !reconsiderLocalSearch && localSecured(sourceIntel, body.id);
      return { bodyId: body.id, observations: matches.length, confidence, consistency,
        resolution: bestBearingResolution, bestBearingResolution, evidenceSeconds: information, evidenceSpan: span,
        requiredEvidenceSeconds: RULES.surveyDwell,
        status: secured ? "secured" : localResult ? "no-relic-found" :
          consistency > 4 ? "inconsistent" : confidence >= 1 ? "surveyed" : "ambiguous",
        ...(localResult ? { localResult: clone(localResult) } : {}),
        updatedAt: matches.at(-1)?.e.receivedAt ?? 0 };
    }).filter(c => c && c.observations >= 2).sort((a, b) => b.confidence - a.confidence || b.observations - a.observations);
    {
      const qualified = new Set(candidates.filter(c => c.status === "surveyed"));
      const plausible = candidates.filter(c => ["surveyed", "ambiguous"].includes(c.status) && c.consistency <= 4);
      for (let i = 0; i < plausible.length; i++) for (let j = i + 1; j < plausible.length; j++) {
        const a = plausible[i], b = plausible[j];
        if (!qualified.has(a) && !qualified.has(b)) continue;
        const left = candidateMatches.get(a.bodyId), right = candidateMatches.get(b.bodyId);
        const shared = new Set(right.filter(m => m.e.angularResolution > 0).map(m => m.e));
        if (!left.some(m => shared.has(m.e))) continue;
        const distinctLeft = left.filter(m => !shared.has(m.e));
        const allLeft = new Set(left.filter(m => m.e.angularResolution > 0).map(m => m.e));
        const distinctRight = right.filter(m => !allLeft.has(m.e));
        if (bodySurveyStats(distinctLeft, RULES).confidence >= 1 && bodySurveyStats(distinctRight, RULES).confidence >= 1) continue;
        for (const [candidate, other] of [[a, b], [b, a]]) {
          candidate.status = "ambiguous";
          (candidate.unresolvedWith ||= []).push(other.bodyId);
        }
      }
    }
    intel.candidates = candidates;
    const qualified = candidates.filter(c => c.status === "surveyed");
    const selected = qualified.length === 1 ? qualified[0] : null;
    intel.fixes = qualified.map(c => ({ kind: "body", bodyId: c.bodyId, epoch: c.updatedAt,
      baseline, observations: c.observations, confidence: c.confidence }));
    intel.identification = { ...intel.identification, candidates: clone(candidates), status: selected ? "localized" :
      candidates.some(c => c.status === "inconsistent") ? "inconsistent-bearings" : "surveying", requiredEvidenceSeconds: RULES.surveyDwell };
    if (selected) {
      const changed = intel.fix?.bodyId !== selected.bodyId;
      intel.fix = { kind: "body", bodyId: selected.bodyId, epoch: selected.updatedAt, baseline, observations: selected.observations, confidence: selected.confidence };
      if (changed && announce) ctx.record(w, "relic-localized", { side, bodyId: selected.bodyId,
        ...(at !== w.time ? { at, time: at } : {}) });
    } else if (intel.fix?.kind === "body" && ["inconsistent", "no-relic-found"].includes(candidates.find(c => c.bodyId === intel.fix.bodyId)?.status)) {
      intel.fix = null;
    }
    return;
  }
  if (baseline < RULES.triangulationBaseline) { intel.identification.status = "need-baseline"; return; }
  const moving = recent.filter(r => !r.anchored);
  Object.assign(intel.identification, { status: "need-mobile-bearings", observations: moving.length, requiredObservations: 6 });
  if (moving.length < 6) return;
  const span = Math.max(1, moving.at(-1).receivedAt - moving[0].receivedAt), epoch = moving.at(-1).receivedAt;
  const finite = w.signalPropagation !== "instant-v1";
  const rows = moving.map(e => {
    let geometry = mobileRayGeometry.get(e);
    if (!geometry) {
      const nx = -Math.sin(e.bearing), ny = Math.cos(e.bearing);
      geometry = { e, nx, ny, rhs: nx * e.x + ny * e.y };
      if (Object.isFrozen(e)) mobileRayGeometry.set(e, geometry);
    }
    return geometry;
  });
  let estimate = null, normal = null;
  for (let iteration = 0; iteration < 6; iteration++) {
    const a = Array.from({ length: 4 }, () => [0, 0, 0, 0]), b = [0, 0, 0, 0];
    for (const { e, nx, ny, rhs } of rows) {
      const delay = estimate && finite ? Math.hypot(estimate[0] - e.x, estimate[1] - e.y) / RULES.lightSpeed : 0;
      const dt = (e.receivedAt - delay - epoch) / span, ux = nx * dt, uy = ny * dt;
      const range = estimate ? Math.hypot(estimate[0] + estimate[2] * dt - e.x, estimate[1] + estimate[3] * dt - e.y) : 1000000;
      const weight = 1 / Math.max(1, (range * e.sigma) ** 2);
      const wx = weight * nx, wy = weight * ny, vx = weight * ux, vy = weight * uy;
      b[0] += wx * rhs; b[1] += wy * rhs; b[2] += vx * rhs; b[3] += vy * rhs;
      a[0][0] += wx * nx; a[0][1] += wx * ny; a[0][2] += wx * ux; a[0][3] += wx * uy;
      a[1][0] += wy * nx; a[1][1] += wy * ny; a[1][2] += wy * ux; a[1][3] += wy * uy;
      a[2][0] += vx * nx; a[2][1] += vx * ny; a[2][2] += vx * ux; a[2][3] += vx * uy;
      a[3][0] += vy * nx; a[3][1] += vy * ny; a[3][2] += vy * ux; a[3][3] += vy * uy;
    }
    normal = a;
    estimate = solve(a, b); if (!estimate) { intel.identification.status = "poor-mobile-geometry"; return; }
  }
  const [x, y, ux, uy] = estimate;
  if (Math.hypot(x, y) > RULES.outerRadius * 3 || Math.hypot(ux, uy) / span > RULES.maxSpeed * 1.5) {
    intel.identification.status = "unreliable-motion-fit"; return;
  }
  const covariance = normal.map((_, i) => solve(normal, normal.map((_, j) => +(i === j))));
  if (covariance.some(c => !c)) { intel.identification.status = "poor-mobile-geometry"; return; }
  let chi = 0;
  for (const { e, nx, ny } of rows) {
    const delay = finite ? Math.hypot(x - e.x, y - e.y) / RULES.lightSpeed : 0, dt = (e.receivedAt - delay - epoch) / span;
    const dx = x + ux * dt - e.x, dy = y + uy * dt - e.y;
    if (dx * ny + dy * -nx <= 0) { intel.identification.status = "poor-mobile-geometry"; return; }
    chi += (ctx.wrap(Math.atan2(dy, dx) - e.bearing) / e.sigma) ** 2;
  }
  const inflation = Math.max(1, chi / Math.max(1, moving.length - 4));
  const major = (covariance[0][0] + covariance[1][1] +
    Math.hypot(covariance[0][0] - covariance[1][1], 2 * covariance[0][1])) / 2;
  const centroidSigma = Math.sqrt(major * inflation);
  let extentSquared = 0, hasExtent = false, nearestRange = Infinity;
  for (const e of moving) {
    const range = Math.hypot(x - e.x, y - e.y);
    nearestRange = Math.min(nearestRange, range);
    if (Number.isFinite(e.angularSpread)) {
      hasExtent = true;
      const noiseSquared = Math.max(0, e.sigma ** 2 - e.angularSpread ** 2);
      extentSquared = Math.max(extentSquared, range ** 2 * Math.max(0, e.angularSpread ** 2 - noiseSquared / 2));
    }
  }
  // SYSTEM's scalar fix uses a conservative isotropic footprint, not a
  // shrinking centroid covariance as proof of resolved formation membership.
  const positionSigma = Math.hypot(centroidSigma, Math.sqrt(extentSquared));
  if (!Number.isFinite(positionSigma) || positionSigma > RULES.outerRadius || positionSigma * 2 >= nearestRange || chi / moving.length > 9) {
    intel.identification.status = "poor-mobile-geometry"; return;
  }
  const originRay = intel.fix?.cargoOrigin == null && moving.find(ray =>
    Number.isSafeInteger(ray.observationId ?? ray.provenance?.evidenceId));
  const cargoOrigin = intel.fix?.cargoOrigin ?? originRay?.observationId ?? originRay?.provenance?.evidenceId;
  intel.fix = { kind: "mobile", x, y, vx: ux / span, vy: uy / span, epoch, baseline,
    ...(cargoOrigin == null ? {} : { cargoOrigin }),
    positionSigma, velocitySigma: Math.sqrt(Math.max(covariance[2][2], covariance[3][3]) * inflation) / span,
    ...(hasExtent ? { centroidSigma, extentSigma: Math.sqrt(extentSquared),
      extentPolicy: "resolution-footprint-isotropic-v1" } : {}),
    observations: moving.length };
  intel.identification.status = "mobile-fix";
}
function mobileKnown(intel) {
  return !!(intel.mobile?.lastReceivedAt != null || intel.mobile?.bearings?.length || intel.mobile?.fix || intel.fix?.kind === "mobile" ||
    intel.bearings?.some(r => r.anchored === false));
}
function mobileActive(intel) { return mobileKnown(intel) && !intel.settlement; }
function localEmpty(intel, bodyId) {
  const result = intel.localSites?.[bodyId];
  return result && !result.supersededAt ? result : null;
}
function localSecured(intel, bodyId) { const result = intel.securedSites?.[bodyId]; return result && !result.supersededAt ? result : null; }
function rememberBodyEvidence(intel, candidates) {
  const history = intel.bodyEvidence ||= {};
  for (const candidate of candidates || []) {
    if (!["surveyed", "inconsistent"].includes(candidate.status)) continue;
    if (localEmpty(intel, candidate.bodyId)) continue;
    if (history[candidate.bodyId]?.epoch > candidate.updatedAt) continue;
    history[candidate.bodyId] = { bodyId: candidate.bodyId, status: candidate.status,
      epoch: candidate.updatedAt, basis: "delivered-body-survey" };
  }
}
const publicSiteEvidence = Object.freeze({ status: "surveyed", epoch: 0, basis: "public-starting-site" });
function bodyEvidence(intel, bodyId, w) {
  if (localSecured(intel, bodyId)) return { bodyId, status: "secured", epoch: intel.securedSites[bodyId].acquiredAt,
    basis: "own-authenticated-pickup" };
  if (localEmpty(intel, bodyId)) return { bodyId, status: "no-relic-found",
    epoch: intel.localSites[bodyId].confirmedAt, basis: "local-completed-extraction" };
  const sites = w?.publicStartingSites;
  for (let i = 0; i < (sites?.length ?? 0); i++) if (sites[i].bodyId === bodyId) return publicSiteEvidence;
  const candidate = (intel.anchored?.candidates || intel.candidates || []).find(c => c.bodyId === bodyId);
  const history = intel.bodyEvidence?.[bodyId];
  const current = !history || !(history.epoch > candidate?.updatedAt);
  if (current && candidate?.status === "inconsistent") return { bodyId, status: "inconsistent",
    epoch: candidate.updatedAt, basis: "delivered-body-survey" };
  if (current && candidate?.status === "surveyed") return { bodyId, status: "surveyed",
    epoch: candidate.updatedAt, basis: "delivered-body-survey" };
  if (history) return history;
  const fix = intel.anchored?.fix?.bodyId === bodyId ? intel.anchored.fix : intel.fix;
  return fix?.kind === "body" && fix.bodyId === bodyId ? { bodyId, status: "surveyed",
    epoch: fix.epoch, basis: "delivered-body-fix" } : null;
}
const emptyCaptureIntel = Object.freeze({});
function captureIntel(w, ship) {
  return Fleet.receiverPicture(ship.physicalGroup ?? ship)?.survey ?? emptyCaptureIntel;
}
function committedCapture(w, ship, flight, { at = w.time, intel = captureIntel(w, ship) } = {}) {
  if (flight.mode !== "capture" || !flight.bodyId) return null;
  let target = ship.captureTarget;
  if (ctx.capturePickupReceipt(ship, flight)) return target?.bodyId === flight.bodyId ? target : null;
  const evidence = bodyEvidence(intel, flight.bodyId, w);
  if (!target || target.bodyId !== flight.bodyId) target = ship.captureTarget = { bodyId: flight.bodyId, status: "awaiting-evidence" };
  if (target.status === "invalidated") return target;
  const status = evidence?.status;
  const contradicted = (status === "inconsistent" || status === "no-relic-found" || status === "secured") &&
    !(target.evidenceEpoch > evidence.epoch);
  if ((!w.relics && mobileActive(intel)) || contradicted) {
    target.status = "invalidated"; target.invalidatedAt = at;
    target.reason = mobileActive(intel) ? "mobile-evidence" : evidence.status;
  } else if (target.status === "awaiting-evidence" && evidence?.status === "surveyed") {
    target.status = "committed"; target.evidenceEpoch = evidence.epoch;
    if (evidence.basis !== undefined) target.basis = evidence.basis;
  }
  return target;
}
function associateMobileEpoch(tracklets, batch, time, at) {
  const options = batch.map(ray => tracklets.filter(t => t.observerId === ray.observerId && t.apertureId === ray.apertureId &&
    time - t.rays.at(-1).receivedAt <= 180 && Math.abs(ctx.wrap(ray.bearing - t.rays.at(-1).bearing)) <
      0.03 + 4 * (ray.sigma + t.rays.at(-1).sigma)));
  batch.forEach((ray, i) => {
    if (options[i].length > 1 || options[i].length === 1 && options.some((o, j) => j !== i && o.includes(options[i][0]))) return;
    const tracklet = options[i][0] || { observerId: ray.observerId, apertureId: ray.apertureId, rays: [] };
    if (!options[i].length) tracklets.push(tracklet);
    tracklet.rays = [...tracklet.rays, ray].filter(r => Fleet.surveyRayLive(at, r.receivedAt)).slice(-256);
  });
}
const MOBILE_ASSOCIATION_POLICY = "delivered-original-mobile-association-v1";
// Receiver-local identity of one delivered original measurement; relay route,
// arrival epoch and hidden source/carrier identities do not participate.
function mobileOriginalId(ray) {
  let original = mobileOriginals.get(ray);
  if (!original) {
    const key = `${ray.observerId ?? ""}|${ray.apertureId ?? ""}`;
    original = { key, id: `${key}|${ray.receivedAt}|${ray.bearing}|${ray.sigma}|${ray.spectrum ?? ""}` };
    if (Object.isFrozen(ray)) mobileOriginals.set(ray, original);
  }
  return original;
}
// R-S3-83: originals order numerically (epoch, bearing, sigma, spectrum), never by
// the decimal text of their identity key; observer/aperture identities break ties last.
function compareMobileOriginals(a, b) {
  for (const key of ["receivedAt", "bearing", "sigma", "spectrum"]) {
    const x = a[key] ?? -Infinity, y = b[key] ?? -Infinity;
    if (x !== y) return x < y ? -1 : 1;
  }
  for (const key of ["observerId", "apertureId"]) {
    const x = a[key] ?? "", y = b[key] ?? "";
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
// A late original replays only its own observer/aperture history from its epoch,
// bounded by retained evidence: the 1800 s window and the 256-ray tracklet cap.
// Reception order is never an admission cursor; incomplete history is refused.
function associateDeliveredOriginals(mobile, rays, at) {
  const tracklets = mobile.tracklets, processed = mobile.originals ||= {};
  mobile.associationPolicy = MOBILE_ASSOCIATION_POLICY;
  delete mobile.processedAt;
  for (const id in processed) if (!Fleet.surveyRayLive(at, processed[id])) delete processed[id];
  const groups = new Map(), admitted = new Set();
  for (const ray of rays) {
    const { id, key } = mobileOriginalId(ray);
    if (admitted.has(id)) continue;
    admitted.add(id);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { key, observerId: ray.observerId ?? "", apertureId: ray.apertureId ?? "",
      cursor: -Infinity, fresh: [] });
    if (processed[id] === undefined) group.fresh.push({ id, ray });
    else group.cursor = Math.max(group.cursor, ray.receivedAt);
  }
  const order = (a, b) => compareMobileOriginals(a.ray, b.ray);
  const notes = [];
  const byIdentity = (a, b) => a.observerId !== b.observerId ? (a.observerId < b.observerId ? -1 : 1) :
    a.apertureId === b.apertureId ? 0 : a.apertureId < b.apertureId ? -1 : 1;
  for (const { key, cursor: latestPrior, fresh } of [...groups.values()].sort(byIdentity)) {
    if (!fresh.length) continue;
    fresh.sort(order);
    const { observerId, apertureId } = fresh[0].ray;
    // Retained tracklets bound the cursor too: their raw rays may have left the live window.
    const cursor = Math.max(latestPrior, ...tracklets
      .filter(t => t.observerId === observerId && t.apertureId === apertureId).map(t => t.rays.at(-1).receivedAt));
    const refuse = (list, outcome) => list.forEach(f => {
      processed[f.id] = f.ray.receivedAt;
      notes.push({ at, observerId, apertureId, receivedAt: f.ray.receivedAt, outcome });
    });
    const late = fresh.filter(f => f.ray.receivedAt <= cursor);
    let replay = fresh, before = null, start = null;
    if (late.length) {
      start = late[0].ray.receivedAt;
      const prior = [], available = new Set();
      for (const ray of rays) {
        const original = mobileOriginalId(ray);
        if (original.key !== key || available.has(original.id) || processed[original.id] === undefined) continue;
        available.add(original.id);
        if (ray.receivedAt >= start) prior.push({ id: original.id, ray });
      }
      const members = tracklets.filter(t => t.observerId === observerId && t.apertureId === apertureId);
      const windowIds = members.flatMap(t => t.rays.filter(r => r.receivedAt >= start).map(r => mobileOriginalId(r).id));
      if (members.some(t => t.rays.length >= 256) || windowIds.some(id => !available.has(id))) {
        refuse(late, "history-unavailable");
        replay = fresh.filter(f => f.ray.receivedAt > cursor);
      } else {
        before = new Set(windowIds);
        for (const t of members) t.rays = t.rays.filter(r => r.receivedAt < start);
        for (let i = tracklets.length - 1; i >= 0; i--) if (!tracklets[i].rays.length) tracklets.splice(i, 1);
        replay = [...prior, ...replay].sort(order);
      }
    }
    for (let i = 0; i < replay.length;) {
      const time = replay[i].ray.receivedAt, batch = [];
      for (; i < replay.length && replay[i].ray.receivedAt === time; i++) batch.push(replay[i]);
      associateMobileEpoch(tracklets, batch.map(b => b.ray), time, at);
      for (const b of batch) processed[b.id] = time;
    }
    if (before) {
      const after = new Set(tracklets.filter(t => t.observerId === observerId && t.apertureId === apertureId)
        .flatMap(t => t.rays.filter(r => r.receivedAt >= start).map(r => mobileOriginalId(r).id)));
      for (const f of late) notes.push({ at, observerId, apertureId, receivedAt: f.ray.receivedAt, windowStart: start,
        outcome: after.has(f.id) ? "reassociated" : "ambiguous-unassociated" });
      for (const id of before) if (!after.has(id)) notes.push({ at, observerId, apertureId, receivedAt: processed[id],
        windowStart: start, outcome: "displaced-by-late-original" });
    }
  }
  if (notes.length) mobile.reconciliations = [...(mobile.reconciliations || []), ...notes].slice(-32);
}
function mobileRaySet(memo, rays) {
  let token = memo.raySets.get(rays);
  if (token) return token;
  // Bubbles can receive the same original through different routes. Intern
  // only ordered fit inputs; never publish another receiver's bearing records.
  const first = rays[0], last = rays.at(-1), origin = r => r.observationId ?? r.provenance?.evidenceId;
  const key = `${rays.length}:${origin(first) ?? first.receivedAt}:${origin(last) ?? last.receivedAt}`;
  let list = memo.current.get(key) || memo.previous.get(key);
  if (list) token = list.find(({ rays: other }) => rays.every((r, i) => {
    const s = other[i];
    return r === s || r.receivedAt === s.receivedAt && Object.is(r.x, s.x) && Object.is(r.y, s.y) &&
      Object.is(r.bearing, s.bearing) && Object.is(r.sigma, s.sigma) && Object.is(r.angularSpread, s.angularSpread) &&
      Boolean(r.anchored) === Boolean(s.anchored) && origin(r) === origin(s);
  }));
  if (!token) token = { rays };
  if (!memo.current.has(key)) memo.current.set(key, list = list?.slice() || []);
  if (!list.includes(token)) list.push(token);
  memo.raySets.set(rays, token);
  return token;
}
function combinedMobileRays(a, b, c, members) {
  const rays = c ? [...a.rays, ...b.rays, ...c.rays] : [...a.rays, ...b.rays];
  if (members) for (let i = 3; i < members.length; i++) rays.push(...members[i].rays);
  return rays.sort((x, y) => x.receivedAt - y.receivedAt);
}
function cachedMobileFit(cache, w, side, a, b, c, at, members) {
  // Weak keys are ordered immutable ray-set tokens, including for consensus fits.
  const length = members?.length ?? (c ? 3 : 2);
  let entry;
  for (let i = 0; i < length; i++) {
    const token = i === 0 ? a : i === 1 ? b : i === 2 ? c : members[i];
    entry = cache.get(token);
    if (!entry) cache.set(token, entry = {});
    if (i + 1 < length) cache = entry.next ||= new WeakMap();
  }
  if (at >= entry.at && Fleet.surveyRayLive(at, entry.first)) return entry;
  const bearings = combinedMobileRays(a, b, c, members);
  const evidence = bearings.filter(r => Fleet.surveyRayLive(at, r.receivedAt));
  const candidate = { bearings };
  triangulateEvidence(w, side, candidate, false, false, false, { at, transientFit: true }, evidence);
  entry.fix = candidate.fix;
  entry.identification = candidate.identification;
  entry.at = at;
  entry.first = evidence[0]?.receivedAt ?? Infinity;
  return entry;
}
function mobileConsensus(choices, eligible, tokens, cache, w, side, at) {
  if (choices.length < 2) return choices;
  const parent = eligible.map((_, i) => i);
  function root(i) {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  }
  for (const { indices } of choices) {
    const first = root(indices[0]);
    for (let i = 1; i < indices.length; i++) parent[root(indices[i])] = first;
  }
  const groups = new Map();
  for (const choice of choices) {
    const first = root(choice.indices[0]);
    let group = groups.get(first);
    if (!group) groups.set(first, group = []);
    group.push(choice);
  }
  const resolved = [];
  for (const group of groups.values()) {
    if (group.length === 1) { resolved.push(group[0]); continue; }
    // Overlap alone is not equivalence: competing tracklets from one observer,
    // or a shared tracklet joining different trajectories, are still ambiguous.
    const distinct = new Set();
    for (const { indices } of group) for (const i of indices) distinct.add(i);
    const indices = [...distinct].sort((a, b) => a - b);
    if (new Set(indices.map(i => eligible[i].observerId)).size !== indices.length) continue;
    const members = indices.map(i => tokens[i]);
    const fit = cachedMobileFit(cache, w, side, members[0], members[1], members[2], at, members);
    const consensus = fit.fix;
    if (!consensus || !group.every(({ fit: { fix } }) => {
      const age = consensus.epoch - fix.epoch;
      // One shared trajectory must lie within each fit's propagated 3σ.
      // This bounds pairwise disagreement without comparing every triple to every other triple.
      return Math.hypot(consensus.x - fix.x - age * fix.vx, consensus.y - fix.y - age * fix.vy) <=
        3 * (fix.positionSigma + age * fix.velocitySigma) &&
        Math.hypot(consensus.vx - fix.vx, consensus.vy - fix.vy) <= 3 * fix.velocitySigma;
    })) continue;
    resolved.push({ indices, fit });
  }
  return resolved;
}
function triangulateMobileTracks(w, side, rays, context = {}) {
  const at = context.at ?? w.time, intel = context.intel ?? w.intel[side];
  const mobile = intel.mobile ||= {};
  // Associate only measured angular continuity, never physical source IDs.
  const live = rays.filter(r => Fleet.surveyRayLive(at, r.receivedAt));
  const prior = mobileInputs.get(mobile);
  const unchanged = prior && prior.tracklets === mobile.tracklets &&
    Fleet.surveyRayLive(at, prior.first) && sameRays(prior.rays, live);
  if (!unchanged) {
    const tracklets = mobile.tracklets = (mobile.tracklets || []).map(t => ({ ...t }));
    associateDeliveredOriginals(mobile, live, at);
    mobile.tracklets = tracklets.filter(t => Fleet.surveyRayLive(at, t.rays.at(-1).receivedAt));
    // Canonical order keeps pairing and local track IDs independent of delivery partition.
    mobile.tracklets.sort((a, b) => compareMobileOriginals(a.rays[0], b.rays[0]));
    let first = Infinity;
    for (const id in mobile.originals) first = Math.min(first, mobile.originals[id]);
    for (const t of mobile.tracklets) first = Math.min(first, t.rays.at(-1).receivedAt);
    mobileInputs.set(mobile, { rays: live, first, tracklets: mobile.tracklets });
  }
  let sides = mobileFits.get(w);
  if (!sides) mobileFits.set(w, sides = {});
  let memo = sides[side];
  const rules = ctx.rulesFor(w);
  if (!memo || memo.rules !== rules || memo.propagation !== w.signalPropagation)
    sides[side] = memo = { rules, propagation: w.signalPropagation, cache: new WeakMap(), raySets: new WeakMap(),
      current: new Map(), previous: new Map(), epoch: Math.floor(at / 30) };
  const epoch = Math.floor(at / 30);
  if (epoch !== memo.epoch) {
    memo.previous = epoch === memo.epoch + 1 ? memo.current : new Map();
    memo.current = new Map();
    memo.epoch = epoch;
  }
  const choices = [];
  const eligible = mobile.tracklets.filter(t => t.rays.length >= 3);
  const tokens = eligible.map(t => mobileRaySet(memo, t.rays));
  const observerCount = new Set(eligible.map(t => t.observerId)).size;
  for (let i = 0; i < eligible.length; i++) for (let j = i + 1; j < eligible.length; j++) {
    const a = eligible[i], b = eligible[j];
    if (a.observerId === b.observerId) continue;
    if (Math.abs(a.rays.at(-1).receivedAt - b.rays.at(-1).receivedAt) > 30) continue;
    const pair = cachedMobileFit(memo.cache, w, side, tokens[i], tokens[j], null, at);
    if (!pair.fix) continue;
    if (observerCount < 3) choices.push({ indices: [i, j], fit: pair });
    else for (let k = j + 1; k < eligible.length; k++) {
      const c = eligible[k];
      if (a.observerId === c.observerId || b.observerId === c.observerId ||
        Math.abs(c.rays.at(-1).receivedAt - a.rays.at(-1).receivedAt) > 30) continue;
      const triple = cachedMobileFit(memo.cache, w, side, tokens[i], tokens[j], tokens[k], at);
      if (triple.fix) choices.push({ indices: [i, j, k], fit: triple });
    }
  }
  const tracks = mobile.tracks ||= [];
  for (const { indices, fit } of mobileConsensus(choices, eligible, tokens, memo.cache, w, side, at)) {
    const f = { ...fit.fix };
    const compatible = tracks.filter(t => {
      const age = f.epoch - t.fix.epoch;
      return Math.hypot(f.x - t.fix.x - t.fix.vx * age, f.y - t.fix.y - t.fix.vy * age) <=
        4 * (f.positionSigma + t.fix.positionSigma + Math.abs(age) * t.fix.velocitySigma) + RULES.maxSpeed * Math.abs(age);
    });
    if (compatible.length > 1) continue;
    const track = compatible[0] || { id: `cargo-${side}-${intel.nextId++}` };
    if (!compatible.length) {
      tracks.push(track);
      if (context.announce !== false) ctx.record(w, "cargo-localized", { side, cargoId: track.id,
        ...(at !== w.time ? { at, time: at } : {}) });
    }
    if (track.fix?.cargoOrigin != null) f.cargoOrigin = track.fix.cargoOrigin;
    const members = indices.map(i => eligible[i]);
    Object.assign(track, { fix: f, bearings: combinedMobileRays(members[0], members[1], members[2], members),
      identification: { ...fit.identification, updatedAt: at }, lastReceivedAt: f.epoch });
    const contact = intel.contacts.find(c => c.id === track.id);
    const data = { ...f, id: track.id, kind: "cargo", layer: 0, deliveredAt: at };
    if (contact) Object.assign(contact, data); else intel.contacts.push(data);
  }
  if (!sameRays(mobile.bearings, rays)) mobile.bearings = rays;
  mobile.lastReceivedAt = rays.at(-1)?.receivedAt ?? mobile.lastReceivedAt ?? null;
  mobile.fix = null;
  mobile.identification = { status: tracks.length ? "independent-cargo-tracks" : "need-unambiguous-association",
    observations: rays.length, tracks: tracks.length };
}
function inferTrackSettlement(w, side, track, anchored, context = {}) {
  const RULES = ctx.rulesFor(w);
  const intel = context.intel ?? w.intel[side];
  if (track.settlement && track.lastReceivedAt > track.settlement.confirmedAt) track.settlement = null;
  if (track.settlement || !track.fix || track.lastReceivedAt == null ||
      !(anchored.lastReceivedAt - track.lastReceivedAt >= RULES.surveyDwell)) return;
  let surveys = settlementSurveys.get(w);
  if (!surveys) settlementSurveys.set(w, surveys = new WeakMap());
  let byEpoch = surveys.get(anchored.bearings);
  if (byEpoch?.rules !== RULES || byEpoch?.propagation !== w.signalPropagation)
    surveys.set(anchored.bearings, byEpoch = { rules: RULES, propagation: w.signalPropagation, values: new Map() });
  let survey = byEpoch.values.get(track.lastReceivedAt);
  if (!survey) {
    const bearings = anchored.bearings.filter(r => r.receivedAt > track.lastReceivedAt);
    triangulateEvidence(w, side, survey = { bearings }, true, false, true, context, bearings, true);
    byEpoch.values.set(track.lastReceivedAt, survey);
  }
  for (const candidate of survey.candidates || []) {
    if (candidate.status !== "surveyed" || candidate.updatedAt - track.lastReceivedAt < RULES.surveyDwell) continue;
    const body = w.bodies.find(b => b.id === candidate.bodyId), f = track.fix;
    const start = Math.max(f.epoch, track.lastReceivedAt), end = Math.min(candidate.updatedAt, track.lastReceivedAt + 1800);
    for (let time = start + 15; time <= end; time += 15) {
      const age = time - f.epoch, sigma = f.positionSigma + age * f.velocitySigma;
      const p = bodyPose(w.bodies, body.id, time), previous = bodyPose(w.bodies, body.id, time - 15);
      const from = { x: f.x + f.vx * (age - 15), y: f.y + f.vy * (age - 15) }, to = { x: f.x + f.vx * age, y: f.y + f.vy * age };
      if (sigma > body.radius || Math.hypot(from.x - previous.x, from.y - previous.y) <= body.radius ||
        Combat.sweptCircle(from, to, previous, p, body.radius) === null) continue;
      const empty = localEmpty(intel, body.id), secured = localSecured(intel, body.id);
      if (empty?.confirmedAt >= track.lastReceivedAt || secured?.acquiredAt >= track.lastReceivedAt) continue;
      track.settlement = { bodyId: body.id, confirmedAt: candidate.updatedAt, mobileEpoch: f.epoch,
        basis: "Delivered inbound trajectory intersects this body within uncertainty, followed by sustained anchored survey; inferred, not authenticated." };
      for (const field of ["localSites", "securedSites"]) if (intel[field]?.[body.id] &&
        [empty, secured].includes(intel[field][body.id]))
        replaceSiteEvidence(intel, field, body.id,
          { supersededAt: candidate.updatedAt, supersededBy: "inferred-settlement" });
      (intel.bodyEvidence ||= {})[body.id] = { bodyId: body.id, status: "surveyed",
        epoch: candidate.updatedAt, basis: "inferred-settlement-survey" };
      return;
    }
  }
}
function triangulate(w, side, context = {}) {
  const RULES = ctx.rulesFor(w);
  const at = context.at ?? w.time, intel = context.intel ?? w.intel[side], announce = context.announce !== false;
  copySurveyState(intel, true);
  if (w.relics) {
    const anchored = intel.anchored ||= {};
    const rays = intel.bearings.filter(r => r.anchored && Fleet.surveyRayLive(at, r.receivedAt))
      .sort((a, b) => a.receivedAt - b.receivedAt);
    const empty = Object.values(intel.localSites || {}), secured = Object.values(intel.securedSites || {});
    let inputs = anchoredInputs.get(w);
    if (!inputs) anchoredInputs.set(w, inputs = new WeakMap());
    const prior = inputs.get(anchored), unchanged = sameRays(anchored.bearings, rays);
    if (!unchanged) anchored.bearings = rays;
    anchored.lastReceivedAt = rays.at(-1)?.receivedAt ?? anchored.lastReceivedAt ?? null;
    if (!unchanged || prior?.rules !== RULES || prior.propagation !== w.signalPropagation ||
        !sameRays(prior.empty, empty) || !sameRays(prior.secured, secured)) {
      triangulateEvidence(w, side, anchored, true, announce, false, context, rays);
      inputs.set(anchored, { rules: RULES, propagation: w.signalPropagation, empty, secured });
    } else if (anchored.identification.updatedAt !== at) anchored.identification = { ...anchored.identification, updatedAt: at };
    rememberBodyEvidence(intel, anchored.candidates);
    triangulateMobileTracks(w, side, intel.bearings.filter(r => !r.anchored).sort((a, b) => a.receivedAt - b.receivedAt), context);
    for (const track of intel.mobile.tracks || []) inferTrackSettlement(w, side, track, anchored, context);
    intel.candidates = anchored.candidates || [];
    // The multi-objective API has no implicit global capture target.
    intel.fix = null; intel.identification = anchored.identification;
    for (const ship of (context.ships ?? ([])).filter(s => s.side === side)) {
      const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
      committedCapture(w, ship, order, { at, intel });
    }
    freezeSurveyState(intel);
    return;
  }
  for (const [key, anchored] of [["anchored", true], ["mobile", false]]) {
    const channel = intel[key] ||= { fix: intel.fix?.kind === (anchored ? "body" : "mobile") ? clone(intel.fix) : null, candidates: [] };
    channel.bearings = intel.bearings.filter(r => r.anchored === anchored).sort((a, b) => a.receivedAt - b.receivedAt);
    channel.lastReceivedAt = channel.bearings.at(-1)?.receivedAt ?? channel.lastReceivedAt ?? null;
    triangulateEvidence(w, side, channel, anchored, announce && !mobileKnown(intel), false, context);
    if (anchored) {
      if (localEmpty(intel, channel.fix?.bodyId)) channel.fix = null;
      rememberBodyEvidence(intel, channel.candidates);
    }
  }
  // A body survey alone cannot retire a cargo track. Require a precise last
  // mobile trajectory consistent with impact, followed by a fresh resolved survey.
  const mobile = intel.mobile, anchored = intel.anchored;
  if (intel.settlement && mobile.lastReceivedAt > intel.settlement.confirmedAt) intel.settlement = null;
  if (!intel.settlement && mobile.fix && mobile.lastReceivedAt !== null) {
    const recent = anchored.bearings.filter(r => r.receivedAt > mobile.lastReceivedAt);
    const survey = { bearings: recent, fix: null };
    triangulateEvidence(w, side, survey, true, false, true, context);
    const candidate = survey.candidates?.find(c => c.bodyId === survey.fix?.bodyId && c.status === "surveyed");
    if (candidate && survey.fix.epoch - mobile.lastReceivedAt >= RULES.surveyDwell) {
      const body = w.bodies.find(b => b.id === candidate.bodyId), f = mobile.fix;
      const end = Math.min(survey.fix.epoch, mobile.lastReceivedAt + 1800);
      const start = Math.max(f.epoch, mobile.lastReceivedAt);
      for (let time = start + 15; time <= end; time += 15) {
        const age = time - f.epoch, sigma = (f.positionSigma ?? Infinity) + age * (f.velocitySigma ?? Infinity);
        const p = bodyPose(w.bodies, body.id, time), previous = bodyPose(w.bodies, body.id, time - 15);
        const from = { x: f.x + f.vx * (age - 15), y: f.y + f.vy * (age - 15) };
        const to = { x: f.x + f.vx * age, y: f.y + f.vy * age };
        if (sigma <= body.radius && Math.hypot(from.x - previous.x, from.y - previous.y) > body.radius &&
          Combat.sweptCircle(from, to, previous, p, body.radius) !== null) {
          intel.settlement = { bodyId: body.id, confirmedAt: survey.fix.epoch, mobileEpoch: f.epoch,
            basis: "Last mobile trajectory intersects this body within uncertainty, followed by sustained anchored survey; inferred, not authenticated." };
          const empty = localEmpty(intel, body.id);
          if (!empty || empty.confirmedAt < mobile.lastReceivedAt) {
            if (empty) replaceSiteEvidence(intel, "localSites", body.id,
              { supersededAt: survey.fix.epoch, supersededBy: "inferred-settlement" });
            anchored.fix = clone(survey.fix);
            anchored.candidates = clone(survey.candidates);
            rememberBodyEvidence(intel, anchored.candidates);
          } else intel.settlement = null;
          break;
        }
      }
    }
  }
  intel.candidates = anchored.candidates;
  const selected = mobileActive(intel) ? mobile : anchored;
  intel.fix = selected.fix;
  intel.identification = selected.identification;
  for (const ship of w.ships.filter(s => s.side === side)) {
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const target = committedCapture(w, ship, order);
    if (target?.status === "invalidated" && ship.extraction &&
      !["no-relic-found", "cargo-acquired"].includes(ship.extraction.status)) {
      Object.assign(ship.extraction, { active: false, lastAt: null, coupling: 0, complete: false });
      ship.captureProgress = 0;
      ctx.extractionResult(w, ship, "invalidated", target.reason);
    }
  }
  freezeSurveyState(intel);
}
function observedFix(fix, time) {
  if (!fix) return null;
  const age = Math.max(0, time - (fix.epoch ?? time));
  return { ...clone(fix), layer: Space.layer(fix), age, stale: age > 180,
    ...(fix.kind === "mobile" ? {
      projectedPositionSigma: (fix.positionSigma ?? 0) + age * (fix.velocitySigma ?? RULES.maxSpeed),
      uncertaintyBasis: "Position sigma at epoch plus age times velocity sigma; constant-velocity estimate, unmodelled manoeuvres are not bounded.",
    } : {}) };
}
function observedChannel(channel, time, context) {
  const RULES = ctx.rulesFor(context || {});
  const bearings = channel?.bearings || [], lastReceivedAt = channel?.lastReceivedAt ?? bearings.at(-1)?.receivedAt ?? null;
  return { bearings: clone(bearings.slice(-64)), fix: observedFix(channel?.fix, time),
    lastReceivedAt, age: lastReceivedAt === null ? null : Math.max(0, time - lastReceivedAt),
    stale: lastReceivedAt !== null && time - lastReceivedAt > 180,
    identification: clone(channel?.identification || { status: "need-bearings", observations: 0, requiredObservations: 2,
      baseline: 0, requiredBaseline: RULES.triangulationBaseline }) };
}
// Three distinct scans per source need to fit inside the shared eight-second ray window.
const STRATEGIC_SCOUT_INTERVAL = 2;
function strategicScoutScans(w) { return (w.mode !== "tactical"); }
function nextStrategicScoutScan(at) {
  return (Math.floor(at / STRATEGIC_SCOUT_INTERVAL) + 1) * STRATEGIC_SCOUT_INTERVAL;
}
function sense(w, { survey = true, scout = w.mode !== "tactical" } = {}) {
  const receivers = w.ships.filter(s => s.alive && moduleCount(s, "sensor"));
  const context = { surveyOnly: !scout, scoutOnly: !survey, recordActiveReceive: w.mode !== "tactical" && scout && survey };
  // Sample an incoming breach on the ordinary scout clock, rather than waiting
  // for the slower relic survey. Overlapping transients still pool together.
  const exposure = w.mode !== "tactical" && (survey || w.emissionEvents?.some(e => e.kind === "breach-spool"));
  if (w.mode === "tactical" && receivers.length)
    context.moduleKinds = new Map(w.ships.flatMap(s => s.inventory.map(m => [m.id, m.type])));
  for (const ship of receivers) {
    if (exposure) senseFiniteExposure(w, ship, w.emissionExposureThrough?.[ship.id] ?? -1e-7);
    senseReceiver(w, ship, null, null, null, w.time, null, context);
    if (survey || exposure) (w.emissionExposureThrough ||= {})[ship.id] = w.time;
  }
  if (survey) w.emissionEvents = Physical.retainEmissions(w.emissionEvents || [], w.ships, w.time, RULES.lightSpeed, 16);
}
function senseFiniteExposure(w, ship, from) {
  const history = w.history[ship.id] || [], events = (w.emissionEvents || []).filter(e => e.side !== ship.side);
  const windows = events.flatMap(e => Physical.emissionExposure(e, history, from, w.time, RULES.lightSpeed, Combat.sampleHistory, w.signalPropagation));
  if (!windows.length) return;
  const law = matchLaw().spectralLaw;
  const cuts = windows.flatMap(q => [q.start, q.end]);
  const origin = Math.min(...cuts), limit = Math.max(...cuts);
  for (let at = origin + 1; at < limit; at += 1) cuts.push(at);
  const schedules = new Map();
  const prefix = w.exposureSchedulePrefixes?.[ship.id];
  if (prefix) for (const [key, { schedule, through }] of Object.entries(prefix.schedules))
    if (through >= prefix.minimum) schedules.set(key, schedule);
  for (const point of history) {
    if (point.time > from && point.time < w.time) cuts.push(point.time);
    for (const g of point.sensorPrograms || point.sensors || []) if (g.schedule)
      schedules.set(scheduleKey(g.schedule), g.schedule);
  }
  for (const { period, phase, duty } of schedules.values())
    for (const window of windows) for (let n = Math.floor((window.start - phase) / period); n <= Math.ceil((window.end - phase) / period); n++)
      for (const at of [phase + n * period, phase + (n + duty) * period])
        if (at > window.start && at < window.end) cuts.push(at);
  cuts.sort((a, b) => a - b);
  const times = cuts.filter((t, i) => !i || t - cuts[i - 1] > 1e-8), batches = new Map();
  for (let i = 1; i < times.length; i++) {
    const start = times[i - 1], end = times[i], at = (start + end) / 2;
    if (!windows.some(q => at >= q.start && at <= q.end)) continue;
    const pose = Combat.sampleHistory(history, at);
    if (!pose?.alive) continue;
    const receiver = { ...ship, ...pose }, context = { ...w, time: at };
    const strategic = w.mode !== "tactical" && w.signalPropagation !== "instant-v1";
    const poses = strategic ? new Map() : null;
    const sample = history => ctx.causalSample(context, history, receiver, at);
    const signals = Object.values(w.moduleHistory || {}).map(history => strategic ?
      strategicSample(context, history, receiver, at, poses) : sample(history))
      .filter(s => s?.alive && s.side !== ship.side);
    signals.push(...events.map(e => sample(Physical.emissionHistory(e))).filter(Boolean));
    // One public-surface test per source at this receiver epoch, shared by the
    // rays and (under the occlusion policy) the jam/deception field.
    let visible = null;
    const visibleSignals = () => visible ||= signals.filter(signal => !blocked(context, receiver, signal, at));
    for (const g of pose.sensorPrograms || pose.sensors || []) {
      if (!Combat.scheduleOn(g.schedule, at)) continue;
      const key = `${g.moduleIds.slice().sort().join(",")}:${Math.floor(at - origin + 1e-8)}`;
      const batch = batches.get(key) || { group: g, rays: [], at: 0, weight: 0, jam: 0, end };
      const field = spectralField(receiver, g, visibleSignals(), law);
      for (const signal of visibleSignals()) {
        const ray = passiveRay(receiver, signal, g, field);
        if (!ray) continue;
        // One second is the calibrated exposure for both finite source types.
        // Integrate actual on-time; do not apply the duty fraction a second time.
        {
          Spectral.scaleRay(ray, (end - start) * g.count / batch.group.count);
          // Home-on-jam: time-weighted jam share of this source module.
          ray.jamShare *= end - start;
        }
        batch.rays.push(ray);
      }
      batch.at += at * (end - start); batch.weight += end - start;
      batch.jam += (field.jamTotal) * (end - start);
      batch.end = end;
      batches.set(key, batch);
    }
  }
  for (const batch of batches.values()) {
    if (!batch.rays.some(r => r.signal.transient)) continue;
    const at = batch.at / batch.weight, pose = Combat.sampleHistory(history, at);
    for (const ray of batch.rays) ray.jamShare /= batch.weight;
    senseReceiver({ ...w, time: at }, { ...ship, ...pose }, [], [batch.group], batch.rays, batch.end, batch.jam / batch.weight);
  }
}
// Callers pass only sources that pass the public-surface test at w.time.
function passiveRay(ship, signal, aperture, field) {
  const dx = signal.x - ship.x, dy = signal.y - ship.y;
  return spectralRay(signal, Math.atan2(dy, dx), Math.hypot(dx, dy), field, aperture, 0);
}
// v18 round trip: every module of aperture g whose actual active window covers
// the scatterer at its emission epoch illuminates it (gain of that window,
// R_tx from the module's own pose); the first one supplies the coded delay.
function activeTransmitter(w, ship, g, signal, sampleSource) {
  let transmit = null, illumination = 0;
  for (const m of ship.inventory.filter(m => g.moduleIds.includes(m.id))) {
    const p = sampleSource(m.id, signal, signal.epoch);
    if (!p?.alive) continue;
    const toward = Math.atan2(signal.y - p.y, signal.x - p.x);
    let width = Infinity;
    for (const s of p.sensors) if (s.active && Math.abs(ctx.wrap(toward - s.heading)) <= s.width / 2) width = Math.min(width, s.width);
    if (width === Infinity || blocked(w, p, signal, signal.epoch)) continue;
    transmit ||= p;
    illumination += Spectral.illumination(width, Math.hypot(signal.x - p.x, signal.y - p.y));
  }
  return transmit ? { transmit, illumination } : null;
}
function senseReceiver(w, ship, transients = null, historicalTasks = null, integratedArrivals = null,
  exposureEnd = w.time, exposureJam = null, context = {}) {
    const law = matchLaw().spectralLaw;
    const at = context.at ?? w.time, own = context.intelligence || w.intel[ship.side];
    const tasks = historicalTasks || groups(ship, "sensor", at, own.contacts, w.bodies, context.allies || w.ships);
    if (!tasks.length) return { taskWindows: 0 };
    let taskWindows = 0;
    const moduleHistories = context.sourceView?.moduleHistories || w.moduleHistory || {};
    const moduleHistory = id => moduleHistories instanceof Map ? moduleHistories.get(id) || [] : moduleHistories[id] || [];
    const native = w.mode === "tactical" && !context.sourceView ? sensingSources.get(w) : null;
    const strategic = w.mode !== "tactical" && !context.sourceView && w.signalPropagation !== "instant-v1";
    const geometries = new Map();
    function sampleSource(id, receiver = ship, receivedAt = at) {
      const history = moduleHistory(id), owned = native?.histories.get(id);
      if (!strategic && (!owned || w.signalPropagation === "instant-v1")) return ctx.causalSample(w, history, receiver, receivedAt);
      const first = geometries.get(receivedAt);
      let query = first;
      if (strategic) while (query && (query.x !== receiver.x || query.y !== receiver.y || query.layer !== receiver.layer))
        query = query.next;
      if (!query || query.x !== receiver.x || query.y !== receiver.y || query.layer !== receiver.layer) {
        query = { x: receiver.x, y: receiver.y, layer: receiver.layer, poses: new Map() };
        if (strategic) query.next = first;
        geometries.set(receivedAt, query);
      }
      const queries = query.poses;
      if (strategic) return strategicSample(w, history, receiver, receivedAt, queries);
      let latest = null;
      for (const trajectory of owned.trajectories) {
        if (!trajectory.supportsLayer(receiver.layer)) continue;
        let pose = queries.get(trajectory);
        if (!queries.has(trajectory)) {
          pose = Combat.retardedSample(trajectory, receiver, receivedAt - native.origin, RULES.lightSpeed);
          queries.set(trajectory, pose);
        }
        if (!pose) continue;
        const epoch = pose.epoch + native.origin, sample = Combat.sampleHistory(history, epoch);
        const span = owned.stateAt(pose.epoch);
        if (sample && span?.trajectory === trajectory && span.state.alive && sample.groupId === span.state.groupId &&
            Space.sameLayer(sample, pose) && (!latest || epoch > latest.epoch))
          latest = { ...sample, x: pose.x, y: pose.y, vx: pose.vx, vy: pose.vy,
            epoch, time: epoch, delay: pose.delay, residual: pose.residual };
      }
      return latest;
    }
    const enqueue = context.queueReport || (report => w.pendingReports.push(report));
    // Emission epochs depend on receiver pose/time, not the receiving aperture
    // or target. Sample each physical history once at this receiver epoch.
    const { surveyOnly, scoutOnly } = context;
    const histories = (moduleHistories instanceof Map ? [...moduleHistories] : Object.entries(moduleHistories))
      .filter(([, history]) => !(native || scoutOnly) || history.at(-1)?.side !== ship.side);
    const sampled = new Map();
    let operations = true;
    if (surveyOnly && !context.sourceView && !transients && !integratedArrivals) {
      const kinds = context.moduleKinds || new Map(w.ships.flatMap(s => s.inventory.map(m => [m.id, m.type])));
      // Unowned source histories can carry operation or noise evidence without typed hardware.
      if (histories.every(([id]) => kinds.has(id))) {
        // Only capture hardware emits operation evidence and only deceivers change the beacon noise field.
        for (const [id, history] of histories) if (kinds.get(id) === "capture" || kinds.get(id) === "deceiver")
          sampled.set(history, sampleSource(id));
        operations = [...sampled.values()].some(signal => signal?.alive && signal.side !== ship.side && signal.operation);
      }
    }
    const signals = histories.filter(([, history]) => operations || sampled.has(history)).map(([id, history]) =>
      sampled.has(history) ? sampled.get(history) : sampleSource(id))
      .filter(signal => signal?.alive && signal.side !== ship.side);
    if (transients) signals.push(...transients);
    // One public-surface test per source at this receiver epoch, shared by the
    // rays and (under the occlusion policy) the jam/deception field.
    let visible = null;
    const visibleSignals = () => visible ||= signals.filter(signal => !blocked(w, ship, signal, at));
    const needOperations = !surveyOnly || signals.some(signal => signal.operation) ||
      integratedArrivals?.some(ray => ray.signal.operation);
    const beacons = (scoutOnly ? [] : ctx.relics(w)).map(r => ctx.causalSample(w, w.relics ? r.history || [] : w.relicHistory, ship, at))
      .filter(b => b && b.alive !== false);
    for (const g of tasks) {
      taskWindows++;
      const apertureId = g.id;
      const field = spectralField(ship, g, visibleSignals(), law);
      if (exposureJam !== null) {
        { field.jamTotal = exposureJam; field.jam = Spectral.jamNoise(exposureJam, law); }
      }
      const emissions = [];
      const surveyKey = `${ship.id}:${g.id}`, surveyDue = !scoutOnly && !transients && at >= ((w.nextSurvey ||= {})[surveyKey] ?? 0);
      if (surveyDue) for (const beacon of beacons)
        emissions.push({ ...beacon, strength: beacon.anchored ? RULES.buriedStrength : RULES.extractionStrength, spectrum: 0 });
      const resolvedEmissions = [];
      const dwell = (g.schedule?.duty ?? 1) * Math.min(8, TAU / Math.max(.05, g.width));
      const nominalSigma = Math.max(.0005, SENSOR.bearingNoise / Math.sqrt(Math.max(.1, dwell))) *
        Math.sqrt((1 + field.jam) / g.count);
      const beaconResolution = (3 * nominalSigma);
      for (const anchored of [true, false]) {
        const rays = emissions.filter(e => e.anchored === anchored && !blocked(w, ship, e, at, e.bodyId)).map(e => {
          const range = Math.hypot(e.x - ship.x, e.y - ship.y);
          return { bearing: Math.atan2(e.y - ship.y, e.x - ship.x), power: e.strength / Math.max(1, range ** 2),
            epoch: e.epoch ?? at, range, emission: e };
        }).filter(r => Math.abs(ctx.wrap(r.bearing - g.heading)) <= g.width / 2);
        for (const pooled of Physical.resolveReturns(rays, beaconResolution, Infinity, { linkage: "single" })) {
          const range = pooled.rays.reduce((n, r) => n + r.power * r.range, 0) / pooled.power;
          resolvedEmissions.push({ x: ship.x + Math.cos(pooled.bearing) * range, y: ship.y + Math.sin(pooled.bearing) * range,
            anchored, strength: pooled.power * Math.max(1, range ** 2), angularSpread: pooled.angularSpread,
            spectrum: pooled.rays.reduce((n, r) => n + r.power * r.emission.spectrum, 0) / pooled.power });
        }
      }
      for (const [index, emission] of resolvedEmissions.entries()) {
        const angle = Math.atan2(emission.y - ship.y, emission.x - ship.x), range = Math.hypot(emission.x - ship.x, emission.y - ship.y);
        const response = Combat.sensorResponse({ range, strength: emission.strength, count: g.count, width: g.width,
          duty: g.schedule?.duty ?? 1, jam: field.jam }, SENSOR);
        if ((response && Math.abs(ctx.wrap(angle - g.heading)) <= g.width / 2)) {
          // v20: the receiver only has its noisy flux measurement; derive everything from it.
          const snr = response.snr * (Combat.powerNoiseFactor(normalNoise(w.seed, `power:${ship.id}:${g.id}:${index}:${at}`)));
          const noiseSigma = emission.anchored ? response.sigma * Math.max(1, Math.sqrt(1 / snr)) : response.sigma;
          const spread = Math.abs(emission.angularSpread +
            normalNoise(w.seed, `beacon-spread:${ship.id}:${g.id}:${index}:${at}`) * noiseSigma / Math.SQRT2);
          const sigma = Math.hypot(noiseSigma, spread);
          // v20: the receiver knows the measured SNR and the beacon class, not the true range; use the
          // range at which that class's nominal strength would produce this SNR.
          const nominal = Combat.sensorResponse({ range: 1, strength: emission.anchored ? RULES.buriedStrength : RULES.extractionStrength,
            count: g.count, width: g.width, duty: g.schedule?.duty ?? 1, jam: field.jam }, SENSOR);
          const spectrumRange = nominal ? Math.sqrt(nominal.snr / snr) : range;
          const spectrumSigma = Math.max(0.02, spectrumRange * sigma / RULES.surveyResolution);
          enqueue({ type: "beacon", side: ship.side, availableAt: at + SENSOR.processingLatency,
            data: { layer: 0, observerId: ship.id, apertureId, x: ship.x, y: ship.y, receivedAt: at, anchored: emission.anchored,
              ...(w.signalPropagation === "instant-v1" ? { emittedAt: at, epoch: at } : {}),
              ...(({ angularSpread: spread, angularResolution: beaconResolution })),
              spectrum: emission.spectrum + normalNoise(w.seed, `spectrum:${ship.id}:${g.id}:${index}:${at}`) * spectrumSigma,
              spectrumSigma, bearing: ctx.wrap(angle + normalNoise(w.seed, `${ship.id}:${g.id}:${index}:${at}`) * sigma), sigma } });
        }
        if (surveyDue) w.nextSurvey[surveyKey] = at + 5;
      }
      if (!needOperations) continue;
      const receive = context.recordActiveReceive && g.active && w.history[ship.id]?.at(-1);
      if (receive?.time === at) (receive.activeReceivers ||= []).push(g);
      const arrivals = integratedArrivals ? [...integratedArrivals] : [];
      let phantoms = null;
      if (!integratedArrivals) for (const signal of visibleSignals()) {
        const dx = signal.x - ship.x, dy = signal.y - ship.y;
        const range = Math.hypot(dx, dy), angle = Math.atan2(dy, dx);
        if (!surveyOnly && !transients && signal.effects?.length)
          phantoms = appendPhantomRays(signal, angle, range, g, phantoms, law);
        const active = g.active && !signal.transient ? activeTransmitter(w, ship, g, signal, sampleSource) : null;
        const ray = spectralRay(signal, angle, range, field, g, active?.illumination || 0);
        if (!ray) continue;
        const transmit = ray.transmit = active?.transmit || null;
        if (transmit) ray.delay = w.signalPropagation === "instant-v1" ? 2 * range / RULES.lightSpeed : at - transmit.epoch;
        arrivals.push(ray);
      }
      const operations = arrivals.some(r => r.signal.operation && !r.signal.transient);
      const pictured = !g.active && operations;
      const separate = phantoms?.length && (g.active || operations);
      if (phantoms && !separate) arrivals.push(...phantoms);
      const resolution = pictured ? 3 * nominalSigma :
        Math.max(.0005, SENSOR.bearingNoise / Math.sqrt(Math.max(1, Math.min(8, TAU / Math.max(.05, g.width)))));
      const resolve = rays => Physical.resolveReturns(rays, resolution, g.active ? 3 * SENSOR.delayNoise / Math.sqrt(g.count) : Infinity,
        { linkage: pictured ? "single" : "complete" });
      // An EW-transformed hull return must not change genuine operation
      // evidence. Leave ordinary operation pooling alone outside EW fields.
      const returns = operations && field.targets.size ? [
        ...resolve(arrivals.filter(r => r.signal.operation)),
        ...resolve(arrivals.filter(r => !r.signal.operation && !r.signal.transient)),
        ...resolve(arrivals.filter(r => r.signal.transient && !r.signal.operation)),
      ] : pictured && arrivals.some(r => r.signal.transient) ?
        [...resolve(arrivals.filter(r => !r.signal.transient)), ...resolve(arrivals.filter(r => r.signal.transient))] :
        resolve(arrivals);
      if (separate) returns.push(...Physical.resolveReturns(phantoms, resolution, Infinity, { linkage: pictured ? "single" : "complete" }));
      for (const [index, returned] of returns.entries()) {
        if (transients && !returned.rays.some(r => r.signal.transient)) continue;
        const range = returned.rays.reduce((n, r) => n + r.power * r.range, 0) / returned.power;
        // v18: a coded return needs its pooled round-trip echo alone to pass
        // the active threshold; otherwise the aperture reports a bearing only.
        const active = returned.delay !== undefined && (integratedArrivals || !!Combat.sensorResponse({ range: 1,
          strength: returned.rays.reduce((n, r) => n + (r.echo || 0), 0), count: g.count, width: g.width,
          duty: integratedArrivals ? 1 : g.schedule?.duty ?? 1, jam: field.jam, active: true }, SENSOR));
        if (scoutOnly && active) continue;
        // Own jam masks the echo above (no range) but is passive bearing signal:
        // home-on-jam uses J_other for a bearing-only return.
        const homing = !active ? Spectral.otherJam(field.jamTotal, returned.rays, law) : null;
        const homeOnJam = homing?.own > 0;
        let activeShare = 0;
        if (homing && !homeOnJam && !transients)
          for (const ray of returned.rays) activeShare += ray.activeShare;
        const cap = homeOnJam ? law.homeOnJamCap : activeShare > 0 ? law.homeOnActiveCap : 0;
        const key = `${g.moduleIds.slice().sort().join(",")}:${index}:${at}`;
        const flux = Combat.powerNoiseFactor(normalNoise(w.seed, `power:${key}`));
        const response = Combat.homingSensorResponse({ range: 1, strength: returned.power, count: g.count, width: g.width,
          duty: integratedArrivals ? 1 : g.schedule?.duty ?? 1, jam: homing ? homing.jam : field.jam, active },
          cap, SENSOR, flux, homeOnJam ? undefined : activeShare);
        if (!response) continue;
        const spread = pictured ? Math.abs(returned.angularSpread +
          normalNoise(w.seed, `operation-spread:${key}`) * response.sigma / Math.SQRT2) : returned.angularSpread;
        const sigma = Math.hypot(response.sigma, spread);
        const measured = returned.bearing + normalNoise(w.seed, key) * sigma;
        const operation = returned.rays.some(r => r.signal.operation);
        if (!scoutOnly && operation) for (const body of w.bodies) {
          let epoch = at;
          for (let i = 0; w.signalPropagation !== "instant-v1" && i < 3; i++) {
            const p = sensingBodyPose(w, body.id, epoch);
            epoch = at - Math.hypot(p.x - ship.x, p.y - ship.y) / RULES.lightSpeed;
          }
          const p = sensingBodyPose(w, body.id, epoch), range = Math.hypot(p.x - ship.x, p.y - ship.y);
          // v20 reports and gates the operation at the sigma its bearing was drawn with.
          const operationSigma = sigma;
          if (Math.abs(ctx.wrap(Math.atan2(p.y - ship.y, p.x - ship.x) - measured)) > 3 * operationSigma + (body.radius + RULES.captureAltitude) / Math.max(1, range)) continue;
          enqueue({ type: "operation", side: ship.side, availableAt: at + SENSOR.processingLatency,
            data: { bodyId: body.id, observerId: ship.id, evidenceId: key, receivedAt: at, bearing: ctx.wrap(measured), bearingSigma: operationSigma, activity: "extraction-like" } });
        }
        const estimate = !surveyOnly && active ? Combat.activeGeometry(ship, returned.rays[0].transmit, measured,
          returned.delay + normalNoise(w.seed, `delay:${key}`) * SENSOR.delayNoise / Math.sqrt(g.count), at, RULES.lightSpeed) : null;
        if (estimate && w.signalPropagation === "instant-v1") estimate.epoch = at;
        // v18: lazy band readout only for an admitted pooled return; one
        // numeric report seed, then integer-mixed per-band draws.
        const spectrum = returned.bands && !surveyOnly ?
          Spectral.spectrumEvidence(Spectral.readout(flux === 1 ? returned.bands : Array.from(returned.bands, power => power * flux), { width: g.width, count: g.count,
            duty: integratedArrivals ? 1 : g.schedule?.duty ?? 1, jam: field.jam,
            signalScale: SENSOR.signalScale * (active ? SENSOR.sensorPower / 10 : 1) }, Spectral.stringSeed(w.seed, `spectrum:${key}`))) : null;
        if (!surveyOnly) enqueue({ type: "contact", side: ship.side, availableAt: exposureEnd + SENSOR.processingLatency,
          data: { ownerId: ship.id, sourceId: ship.id, layer: Space.layer(ship), kind: estimate ? "track" : "bearing",
            channel: active ? "targeter" : transients ? "flash" : "scout",
            exposureId: key, scanId: `${g.moduleIds.slice().sort().join(",")}:${at}`, receivedAt: exposureEnd, exposureAt: at,
            measuredPower: returned.power * flux, measuredSNR: response.snr,
            measuredNoise: 1 + (homing ? homing.jam : field.jam),
            sensorModuleIds: g.moduleIds.slice(), sensorGroupId: g.id,
            sensorWidth: g.width, sensorDuty: integratedArrivals ? 1 : g.schedule?.duty ?? 1,
            ...(spectrum ? { spectrum } : {}),
            receiverX: ship.x, receiverY: ship.y, bearing: ctx.wrap(measured), bearingSigma: sigma, epoch: estimate?.epoch ?? at,
            ...(!active ? { angularResolution: resolution, angularSpread: spread } : {}),
            activity: operation ? "extraction-like" : null,
            ...(estimate ? { x: estimate.x, y: estimate.y,
              measurementRangeEstimateKm: Math.hypot(estimate.x - ship.x, estimate.y - ship.y),
              // v20 scales by the delivered estimate's range; true range would leak hidden geometry.
              positionSigma: Math.max(0.1, (Math.hypot(estimate.x - ship.x, estimate.y - ship.y)) * response.sigma) } : {}) } });
    }
  }
  return { taskWindows };
}
function deliver(w) {
  const FleetBubbles = Fleet;
  FleetBubbles.settleBubbles(w);
  const ready = w.pendingReports.filter(r => r.availableAt <= w.time);
  w.pendingReports = w.pendingReports.filter(r => r.availableAt > w.time);
  for (const r of ready) {
    let processedContact;
    const intel = w.intel[r.side];
    if (r.type === "beacon") {
      if (!r.data.anchored && (!mobileKnown(intel) || intel.settlement && r.data.receivedAt > intel.settlement.confirmedAt))
        ctx.record(w, "relic-signal-mobile", { side: r.side, reason: "Delivered mobile cargo evidence; anchored candidates remain independent." });
      if (!r.data.anchored && intel.settlement && r.data.receivedAt > intel.settlement.confirmedAt) intel.settlement = null;
      FleetBubbles.sensorReport(w, ctx.systemApi, r);
      FleetBubbles.storeRecord(r.data);
      FleetBubbles.editRecordList(intel.bearings, records => {
        records.push(r.data);
        if (records.filter(e => e.anchored === r.data.anchored).length > 1024)
          records.splice(records.findIndex(e => e.anchored === r.data.anchored), 1);
      });
    } else if (r.type === "operation") {
      const hadObservationId = Object.hasOwn(r.data, "observationId");
      FleetBubbles.sensorReport(w, ctx.systemApi, r);
      const operations = intel.operations ||= [];
      const index = operations.findIndex(o => o.bodyId === r.data.bodyId);
      FleetBubbles.editRecordList(operations, records => {
        const update = index >= 0 && !hadObservationId ?
          Object.fromEntries(Object.entries(r.data).filter(([key]) => key !== "observationId")) : r.data;
        const data = FleetBubbles.storeRecord(index >= 0 ? { ...records[index], ...update } : r.data);
        if (index >= 0) records[index] = data; else records.push(data);
      });
    } else {
      const observer = w.ships.find(s => s.id === r.data.ownerId);
      if ((!observer || !Bubbles.live(observer))) continue;
      r.data.sourceId ??= r.data.observerId ?? observer.id;
      const picture = Fleet.ensure(observer);
      const candidates = Object.values(picture.contacts);
      const matches = candidates.filter(c => (!c.supersededBy && !c.mergedInto) && Space.sameLayer(c, r.data) &&
        (c.channel === "flash") === (r.data.channel === "flash") &&
        r.data.epoch - (Fleet.observationEpoch(c) ?? -Infinity) <= 180 &&
        c.scanId !== r.data.scanId &&
        (c.kind === "track" && r.data.kind === "track" ? Math.hypot(c.x + (c.vx || 0) * (r.data.epoch - c.epoch) - r.data.x,
          c.y + (c.vy || 0) * (r.data.epoch - c.epoch) - r.data.y) <= 4 * (c.positionSigma + r.data.positionSigma) +
            RULES.maxSpeed * Math.abs(r.data.epoch - c.epoch) :
          c.kind !== "track" && !c._crossFix && (c.sourceId ?? c.ownerId) === r.data.sourceId &&
            Math.abs(ctx.wrap((c.bearing || 0) - r.data.bearing)) <=
              Math.max(.015, 4 * (c.bearingSigma || 0) + 4 * r.data.bearingSigma)));
      const cost = c => {
        if (c.kind !== "track" || r.data.kind !== "track")
          return Math.abs(ctx.wrap((c.bearing || 0) - r.data.bearing));
        const dt = r.data.epoch - c.epoch;
        const variance = Math.max(1e-12, c.positionSigma ** 2 + r.data.positionSigma ** 2 +
          ((c.velocitySigma ?? RULES.maxSpeed) * dt) ** 2);
        const residual2 = (c.x + (c.vx || 0) * dt - r.data.x) ** 2 +
          (c.y + (c.vy || 0) * dt - r.data.y) ** 2;
        return residual2 / variance + 2 * Math.log(Math.max(1, variance / r.data.positionSigma ** 2));
      };
      matches.sort((a, b) => Number(b.kind === "track") - Number(a.kind === "track") || cost(a) - cost(b) ||
        (Fleet.observationEpoch(b) ?? -Infinity) - (Fleet.observationEpoch(a) ?? -Infinity) || a.id.localeCompare(b.id));
      let contact = matches[0] && Fleet.writableContact(picture, matches[0]);
      if (!contact) {
        const counters = observer.receiverIdentityCounters ||= { contacts: 0, observations: 0, scans: 0 };
        contact = { id: Combat.allocateContactId(observer.id, counters) };
        intel.contacts.push(contact);
      }
      Fleet.reportIdentity(w, observer, r.data);
      let posterior;
      if (r.data.kind === "track") {
        const estimate = Combat.estimateTrack(contact, { ...r.data }, SENSOR);
        if (estimate.rejected) continue;
        posterior = { ...estimate.state, ...(estimate.anchor ? { _anchor: estimate.anchor } : {}), _evidence: estimate.evidence,
          observations: (contact.observations || 0) + 1 };
      }
      for (const key of ["measurement", "measurementEpoch", "stateEpoch", "observationId", "evidenceIds", "evidenceIdsOmitted"])
        if (!Object.hasOwn(r.data, key)) delete contact[key];
      const priorBands = contact.bands;
      Object.assign(contact, r.data, posterior, { deliveredAt: w.time,
        measurementEpoch: r.data.epoch, stateEpoch: posterior?.epoch ?? r.data.epoch,
        measurement: Fleet.measurement({ ...r.data, deliveredAt: w.time, originReceiverId: observer.id }) });
      if (contact.sweptClear && Fleet.contactSupportAt(contact) > contact.sweptClear.at) delete contact.sweptClear;
      if (r.data.kind === "track" && contact._crossFix) {
        delete contact._crossFix; delete contact.crossFix; delete contact.provenance;
      }
      // v18: the contact's band summary fuses its own delivered readouts by
      // exposure epoch; a report without a spectrum keeps the prior summary.
      if (r.data.spectrum) contact.bands = Spectral.fuseBands(priorBands, r.data.spectrum,
        r.data.exposureAt ?? r.data.receivedAt, r.data.measuredSNR);
      processedContact = contact;
    }
    if (!["beacon", "operation"].includes(r.type)) FleetBubbles.sensorReport(w, ctx.systemApi, r, processedContact);
    if (processedContact)
      FleetBubbles.storeContact(FleetBubbles.ensure(w.ships.find(s => s.id === r.data.ownerId)), processedContact);
  }
  FleetBubbles.publishPassivePictures(w, ctx.systemApi);
  for (const side of SIDES) if (ready.some(r => r.side === side && r.type === "beacon")) triangulate(w, side);
  if (ready.some(r => r.type === "beacon")) FleetBubbles.surveyBubbles(w, ctx.systemApi);
  // Delivered tracks are historical evidence, not authenticated jump/kill telemetry.
}
  return {
    MOBILE_ASSOCIATION_POLICY, STRATEGIC_SCOUT_INTERVAL, activeTransmitter,
    associateDeliveredOriginals, associateMobileEpoch, blocked, bodyEvidence, bodySurveyStats,
    captureIntel, committedCapture, compareMobileOriginals, copySurveyState, deliver,
    emptyCaptureIntel, freezeSurveyState, groupValueEqual, groups, inferTrackSettlement, localEmpty,
    localSecured, mobileActive, mobileKnown, mobileOriginalId, nextStrategicScoutScan,
    observedChannel, observedFix, passiveRay, publicBodyTarget, publicSiteEvidence, remember,
    rememberBodyEvidence, replaceSiteEvidence, sameGroupKey, sense, senseFiniteExposure,
    senseReceiver, solve, spectralField, spectralRay, strategicScoutScans, surveyBaseline,
    surveyBaselines, surveyGeometry, surveyMatch, sweepCoverage, systemPointing, triangulate, triangulateEvidence,
    triangulateMobileTracks, trimSystemHistories,
  };
}
module.exports = { create };
