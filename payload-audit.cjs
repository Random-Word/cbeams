"use strict";
const finite = value => Number.isFinite(value) ? value : null;
const sideOf = body => body.side === "a" || body.side === "b" ? body.side :
  body.team === "friendly" ? "a" : body.team === "enemy" ? "b" : null;
const live = module => module.alive !== false && (module.hp == null || module.hp > 0);
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const pick = (object, keys) => Object.fromEntries(keys.filter(key => object?.[key] !== undefined)
  .map(key => [key, object[key]]));
const fit = modules => Object.fromEntries([...new Set(modules.map(m => m.type))].sort()
  .map(type => [type, modules.filter(m => m.type === type && live(m)).length]));
const limits = Object.freeze({ hulls: 64, modules: 2048, timeline: 96, events: 128, strikes: 32,
  carriers: 32, noise: 128, candidates: 16 });
function bounded(rows, limit) {
  return { rows: rows.slice(0, limit), total: rows.length, omitted: Math.max(0, rows.length - limit) };
}
function payloadAudit({ rowLimit = limits.timeline } = {}) {
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1 || rowLimit > limits.timeline)
    throw new TypeError("Payload timeline limit must be 1..96.");
  const hulls = new Map(), modules = new Map(), noise = new Map(), poses = new Map();
  const seenMeasurements = new Map(), eventKeys = new Set(), eventRecords = new Map(), pulseOrigins = new Map();
  const moduleDamage = new Map();
  const nativeRanges = [];
  const nativeThrough = new Map();
  let frames = 0, maxFrameGap = 0, lastFrameAt = null;
  let omittedMeasurementPublications = 0, omittedNoisePublications = 0;
  function hull(id, side) {
    if (!hulls.has(id)) {
      if (hulls.size >= limits.hulls) throw new Error("Payload audit capacity exceeded.");
      hulls.set(id, { hullId: id, side, warheadModuleIds: new Set(), jammerModuleIds: new Set(), deceiverModuleIds: new Set(),
        jammedSamples: 0,
        firstAt: Infinity, lastAt: -Infinity, fitChanges: [], timeline: [], strikes: [],
        damage: [], outcomes: [], firstDetection: null, firstRangedTrack: null, firstUniqueRangedTrack: null,
        fitChangeTotal: 0, latestFit: null,
        totals: { timeline: 0, damage: 0, outcomes: 0, strikes: 0 }, latestKey: null, latest: null });
    }
    return hulls.get(id);
  }
  function append(row, field, value, limit) {
    row.totals[field]++;
    if (row[field].length < limit) row[field].push(value);
  }
  function rememberModule(m, body, at) {
    if (!modules.has(m.id)) {
      if (modules.size >= limits.modules) throw new Error("Payload audit capacity exceeded.");
      modules.set(m.id, { moduleId: m.id, type: m.type, carriers: [], carrierCount: 0, lastHull: null });
    }
    const record = modules.get(m.id);
    let index = record.carriers.findIndex(c => c.at >= at);
    if (index < 0) index = record.carriers.length;
    if (record.carriers[index]?.at === at) record.carriers[index].hullId = body.id;
    else if (record.carriers[index - 1]?.hullId !== body.id) {
      record.carrierCount++;
      if (record.carriers.length < limits.carriers) record.carriers.splice(index, 0, { hullId: body.id, at });
    }
    for (let i = record.carriers.length - 1; i > 0; i--) if (record.carriers[i].hullId === record.carriers[i - 1].hullId) {
      record.carriers.splice(i, 1); record.carrierCount--;
    }
    record.lastHull = record.carriers.at(-1)?.hullId ?? body.id;
  }
  function effects(body) {
    return (body.deceptionGroups || []).map(g => ({
      ...pick(g, ["id", "effect", "width", "heading", "count", "targetId", "concealBands", "projectBands"]),
      pointing: pick(body.orders?.deceiver, ["mode", "targetId", "heading"]),
    }));
  }
  function rememberPose(body, at) {
    let history = poses.get(body.id);
    if (!history) poses.set(body.id, history = []);
    const value = { at, ...pick(body, ["x", "y", "vx", "vy", "layer"]), side: sideOf(body),
      alive: body.alive, effects: effects(body) };
    if (history.at(-1)?.at === at) history[history.length - 1] = value;
    else if (!history.length || at > history.at(-1).at) history.push(value);
    while (history.length > 2 && history[1].at < at - 32) history.shift();
  }
  function poseAt(id, at) {
    const history = poses.get(id) || [];
    let a, b;
    for (const pose of history) {
      if (pose.at <= at) a = pose;
      else { b = pose; break; }
    }
    if (!a) return null;
    if (!b || a.at === at) return { ...a, sampleGapSeconds: 0, extrapolated: a.at !== at };
    if (a.layer !== b.layer) return null;
    const fraction = (at - a.at) / (b.at - a.at);
    return { ...a, ...Object.fromEntries(["x", "y", "vx", "vy"].map(key =>
      [key, a[key] + (b[key] - a[key]) * fraction])), at,
      sampleGapSeconds: b.at - a.at, extrapolated: false };
  }
  function alignment(body, others) {
    return others.filter(other => sideOf(other) && sideOf(other) !== sideOf(body) && other.alive !== false &&
      (other.layer ?? 0) === (body.layer ?? 0)).map(other => {
      const bearing = Math.atan2(other.y - body.y, other.x - body.x);
      return { receiverId: other.id, rangeKm: Math.hypot(other.x - body.x, other.y - body.y),
        bearing, effects: effects(body).map(g => ({ id: g.id, effect: g.effect,
          heading: g.heading, width: g.width, count: g.count,
          facing: Number.isFinite(g.heading) && Number.isFinite(g.width) ?
            Math.abs(wrap(bearing - g.heading)) <= g.width / 2 : null })) };
    });
  }
  function observeFrame(frame, origin = 0, source = "published-native-frame", config = {}) {
    const at = origin + frame.time, bodies = frame.bodies || [];
    if (!Number.isFinite(at)) return;
    if (source === "published-native-frame") {
      if (at < (nativeThrough.get(origin) ?? -Infinity)) return;
      nativeThrough.set(origin, at);
    }
    frames++;
    if (source === "published-native-frame") {
      if (lastFrameAt !== null) maxFrameGap = Math.max(maxFrameGap, at - lastFrameAt);
      lastFrameAt = at;
    }
    for (const body of bodies) {
      rememberPose(body, at);
      for (const module of body.modules || []) rememberModule(module, body, at);
      const payload = (body.modules || []).filter(m => m.type === "warhead");
      const deceivers = (body.modules || []).filter(m => m.type === "deceiver");
      const jammer = deceivers.filter(() => effects(body).some(g => g.effect === "jam"));
      if (!payload.length && !deceivers.length && !hulls.has(body.id)) continue;
      const row = hull(body.id, sideOf(body));
      payload.forEach(m => row.warheadModuleIds.add(m.id));
      jammer.forEach(m => row.jammerModuleIds.add(m.id));
      deceivers.forEach(m => row.deceiverModuleIds.add(m.id));
      if (effects(body).some(g => g.effect === "jam" && g.count > 0)) row.jammedSamples++;
      row.firstAt = Math.min(row.firstAt, at); row.lastAt = Math.max(row.lastAt, at);
      const inventory = fit(body.modules || []);
      if (JSON.stringify(row.latestFit) !== JSON.stringify(inventory)) {
        row.fitChangeTotal++;
        if (row.fitChanges.length < rowLimit)
          row.fitChanges.push({ at, fit: inventory, moduleIds: (body.modules || []).filter(live).map(m => m.id) });
      }
      row.latestFit = inventory;
      const driveCount = (body.modules || []).filter(m => m.type === "drive" && live(m)).length;
      const force = body.controlForce, thrust = force && Number.isFinite(force.fx) && Number.isFinite(force.fy) ?
        Math.hypot(force.fx, force.fy) : null;
      const activity = finite(body.auditThrust);
      const state = { source, alive: body.alive !== false, driveCount,
        thrustOn: driveCount === 0 ? false : thrust === null ? activity === null ? null : activity > 0 : thrust > 0,
        thrustForce: thrust, emergencyPower: body.controlEmergency === true,
        deceivers: effects(body), strikeArming: body.strikeArming ? {
          ...pick(body.strikeArming, ["mode", "targetId", "armRange", "armed", "token"]),
          startedAt: finite(body.strikeArming.startedAt) === null ? null : origin + body.strikeArming.startedAt,
          armedAt: finite(body.strikeArming.armedAt) === null ? null : origin + body.strikeArming.armedAt } : null };
      const key = JSON.stringify({ ...state, thrustForce: undefined,
        deceivers: state.deceivers.map(g => ({ ...g, heading: undefined })) });
      if (row.latestKey !== key || !row.latest || at < row.latest.from) {
        const segment = { from: at, through: at, ...state, firstAlignment: alignment(body, bodies),
          lastAlignment: alignment(body, bodies), samples: 1 };
        append(row, "timeline", segment, rowLimit); row.latest = segment; row.latestKey = key;
      } else {
        row.latest.through = at; row.latest.samples++;
        row.latest.lastAlignment = alignment(body, bodies);
        row.latest.thrustForceMax = Math.max(row.latest.thrustForceMax || 0, thrust || 0);
      }
    }
    for (const contact of frame.contacts || []) observeContact(contact, at, origin, bodies, config);
  }
  function observeContact(q, at, origin, bodies, config = {}) {
    if (!["scout", "flash", "targeter", "passive-cross-fix"].includes(q.channel || q.source)) return;
    const m = q.measurement || q, receiverId = q.ownerId ?? q.observerId;
    const acceptedAt = finite(m.acceptedAt ?? q.deliveredAt);
    const receivedAt = finite(m.receivedAt ?? q.receivedAt), epoch = finite(q.measurement?.epoch ?? q.measurementEpoch ?? q.epoch);
    if (acceptedAt === null || receivedAt === null || epoch === null ||
        acceptedAt + origin > at || q.mergedInto || q.supersededBy) return;
    const identity = `${receiverId}:${q.id}`;
    if (seenMeasurements.get(identity)?.observationId === m.observationId) return;
    if (seenMeasurements.size >= 8192 && !seenMeasurements.has(identity)) {
      for (const [key, old] of seenMeasurements) if (old.receivedAt < at - 180) seenMeasurements.delete(key);
      if (seenMeasurements.size >= 8192) { omittedMeasurementPublications++; return; }
    }
    if (origin + receivedAt < at - 180) return;
    seenMeasurements.set(identity, { observationId: m.observationId, receivedAt: origin + receivedAt });
    const sensorIds = m.sensorModuleIds || q.sensorModuleIds || [];
    const channel = q.channel || q.source;
    const noiseKey = `${receiverId}:${channel}:${sensorIds.join(",")}`;
    if (!noise.has(noiseKey)) {
      if (noise.size >= limits.noise) omittedNoisePublications++;
      else noise.set(noiseKey, { receiverId, sensorModuleIds: sensorIds, channel, count: 0,
        firstAt: origin + receivedAt, lastAt: origin + receivedAt, min: null, max: null });
    }
    const n = noise.get(noiseKey), floor = finite(q.measuredNoise);
    if (n) {
      n.count++; n.lastAt = origin + receivedAt;
      if (floor !== null) { n.min = n.min === null ? floor : Math.min(n.min, floor); n.max = n.max === null ? floor : Math.max(n.max, floor); }
    }
    const receiver = bodies.find(b => b.id === receiverId);
    if (!receiver) return;
    const sensorReceiverId = m.originReceiverId ?? q.sourceId ?? receiverId;
    const rx = poseAt(sensorReceiverId, origin + receivedAt);
    const receiverX = q.receiverX ?? rx?.x, receiverY = q.receiverY ?? rx?.y;
    function sourcePose(body) {
      if (![receiverX, receiverY].every(Number.isFinite)) return null;
      let sourceAt = origin + (q.kind === "track" ? epoch : receivedAt), p;
      for (let i = 0; i < 4; i++) {
        p = poseAt(body.id, sourceAt);
        if (!p || p.extrapolated) return null;
        if (q.kind === "track" || config.signalPropagation === "instant-v1") break;
        sourceAt = origin + receivedAt - Math.hypot(p.x - receiverX, p.y - receiverY) / (config.c || 299792.458);
      }
      return p && { ...p, sourceEpoch: sourceAt };
    }
    const candidates = [];
    for (const body of bodies) {
      if (body.id === receiverId || body.id === sensorReceiverId || body.alive === false ||
          (body.layer ?? 0) !== (q.layer ?? 0)) continue;
      let error, gate;
      if (q.kind === "bearing") {
        const p = sourcePose(body);
        if (!p || p.extrapolated) continue;
        const bearing = Math.atan2(p.y - receiverY, p.x - receiverX);
        error = Math.abs(wrap(bearing - q.bearing)); gate = 3 * (q.bearingSigma || 0);
      } else if (q.kind === "track") {
        error = Math.hypot(q.x - body.x, q.y - body.y);
        gate = 3 * (q.positionSigma || q.sigmaM || 0) + (body.radius || 0);
      } else continue;
      if (Number.isFinite(error) && gate > 0 && error <= gate) candidates.push({ hullId: body.id, residual: error, gate });
    }
    for (const candidate of candidates) {
      const row = hulls.get(candidate.hullId);
      if (!row?.warheadModuleIds.size || row.side === sideOf(receiver)) continue;
      const body = bodies.find(b => b.id === candidate.hullId);
      if (!body.modules?.some(m => m.type === "warhead" && live(m))) continue;
      const p = sourcePose(body);
      const record = { observedInFrameAt: at, deliveredAt: origin + acceptedAt,
        receivedAt: origin + receivedAt, evidenceEpoch: origin + epoch, receiverId,
        originalReceiverId: m.originReceiverId ?? q.sourceId ?? receiverId,
        contactId: q.id, observationId: m.observationId ?? q.observationId, channel,
        sensorModuleIds: sensorIds, sensorGroupId: q.sensorGroupId ?? null,
        measuredSNR: finite(q.measuredSNR), measuredNoiseFloor: floor,
        bandSNR: q.spectrum?.snr ?? null, spectrumPresentMask: q.spectrum?.present ?? null,
        association: candidates.length === 1 ? "unique 3-sigma geometric candidate; not authenticated" :
          "ambiguous 3-sigma geometric candidates; not authenticated or proven pooled",
        candidates: bounded(candidates, limits.candidates),
        rangeKm: p ? Math.hypot(p.x - receiverX, p.y - receiverY) : null,
        rangeBasis: "interpolated truth at echo epoch / retarded passive source epoch; geometric candidate only",
        sourceEpoch: p?.sourceEpoch ?? null,
        poseSampleGapSeconds: p?.sampleGapSeconds ?? null,
        concealment: p ? p.effects.filter(g => g.effect === "conceal").map(g => ({
          ...g, bearingToReceiver: Math.atan2(receiverY - p.y, receiverX - p.x),
          facing: g.count > 0 && Math.abs(wrap(Math.atan2(receiverY - p.y, receiverX - p.x) - g.heading)) <= g.width / 2,
          basis: "last sampled cone at inferred source epoch; not exact continuous pointing" })) : [] };
      if (!row.firstDetection || record.deliveredAt < row.firstDetection.deliveredAt) row.firstDetection = record;
      if (q.kind === "track" && channel === "targeter" && (!row.firstRangedTrack || record.deliveredAt < row.firstRangedTrack.deliveredAt))
        row.firstRangedTrack = record;
      if (q.kind === "track" && channel === "targeter" && candidates.length === 1 &&
          (!row.firstUniqueRangedTrack || record.deliveredAt < row.firstUniqueRangedTrack.deliveredAt))
        row.firstUniqueRangedTrack = record;
    }
  }
  function observeWorld(w, game, chunks = []) {
    for (const chunk of chunks) {
      const through = Math.max(chunk.origin, ...chunk.frames.filter(f => chunk.origin + f.time <= w.time).map(f => chunk.origin + f.time));
      const previous = nativeRanges.at(-1);
      if (previous && chunk.origin <= previous[1]) previous[1] = Math.max(previous[1], through);
      else {
        if (nativeRanges.length >= 1024) throw new Error("Payload audit capacity exceeded.");
        nativeRanges.push([chunk.origin, through]);
      }
    }
    for (const ship of w.ships || []) {
      for (const m of ship.inventory || []) rememberModule(m, ship, w.time);
      if (!(ship.inventory || []).some(m => m.type === "warhead") && !hulls.has(ship.id)) continue;
      const row = hull(ship.id, ship.side);
      for (const m of ship.inventory || []) if (m.type === "warhead") row.warheadModuleIds.add(m.id);
      const legs = ship.flight?.mode === "sequence" ? ship.flight.legs || [] : [ship.flight];
      legs.forEach((leg, index) => {
        if (leg?.mode !== "strike") return;
        const policy = game?.fusePolicy?.(w) ?? w.fusePolicy ?? null;
        const authored = { leg: index, flightStartedAt: ship.flight?.startedAt ?? null, fusePolicy: policy,
          arm: leg.arm ?? (policy === "strike-armed-v1" ? "terminal" : null),
          armRange: leg.armRange ?? (policy === "strike-armed-v1" ? 100 : null),
          ...pick(leg, ["contactId", "targetId", "target", "horizon", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "duration"]) };
        if (row.strikes.some(s => JSON.stringify(s.order) === JSON.stringify(authored))) return;
        append(row, "strikes", { observedAt: w.time, order: authored, status: "standing/authored; execution requires arming timeline or receipt" }, limits.strikes);
      });
    }
    // SYSTEM retains source histories at physical seams outside tactical execution.
    // Native coverage wins where both projections exist; neither path evaluates guidance.
    const times = new Map();
    for (const [id, history] of Object.entries(w.moduleHistory || {})) {
      const module = modules.get(id);
      if (!module) continue;
      for (const p of history) {
        if (p.time > w.time || nativeRanges.some(([from, through]) => p.time >= from && p.time <= through) ||
            p.time < (module.historyThrough ?? -Infinity) ||
            p.time === module.historyThrough && p === module.historyLast) continue;
        if (!times.has(p.time)) times.set(p.time, new Map());
        const groups = times.get(p.time);
        if (!groups.has(p.groupId)) groups.set(p.groupId, { id: p.groupId, side: p.side,
          ...pick(p, ["x", "y", "vx", "vy", "layer"]), alive: false, modules: [], deceptionGroups: [], auditThrust: 0 });
        const body = groups.get(p.groupId);
        body.alive ||= p.alive;
        body.modules.push({ id, type: module.type, hp: null, alive: p.alive });
        body.deceptionGroups.push(...(module.type === "deceiver" ? p.effects || [] : []));
        if (module.type === "drive" && p.alive) body.auditThrust += Math.max(0, p.signature - (w.ships.flatMap(s => s.inventory).find(m => m.id === id)?.coldSignature ?? .05));
      }
      module.historyThrough = w.time;
      module.historyLast = history.at(-1);
    }
    const publications = [...times].map(([time, groups]) => ({
      frame: { time, bodies: [...groups.values()], contacts: [] }, origin: 0,
      source: "retained-SYSTEM-module-source-history", config: {} }));
    for (const chunk of chunks) for (const frame of chunk.frames)
      if (chunk.origin + frame.time <= w.time) publications.push({
        frame, origin: chunk.origin, source: "published-native-frame", config: chunk.config });
    publications.sort((a, b) => a.origin + a.frame.time - b.origin - b.frame.time);
    for (const publication of publications)
      observeFrame(publication.frame, publication.origin, publication.source, publication.config);
    for (const chunk of chunks) for (const event of chunk.events)
      if (chunk.origin + event.time <= w.time) observeEvent(event, chunk.origin);
    for (const event of w.events || []) if (/warhead|combat-blast|drive-burnout/.test(event.type))
      observeEvent({ ...event, time: event.at ?? event.time, actorId: event.actorId ?? event.shipId });
    if (game && w.mode !== "tactical") {
      const bodies = (w.ships || []).map(s => ({ ...s, modules: s.inventory }));
      for (const side of ["a", "b"]) for (const q of game.observe(w, side).contacts || []) observeContact(q, w.time, 0, bodies);
    }
  }
  function observeAuthored(command, side, at, policy) {
    for (const group of command?.groups || []) for (const id of group.shipIds || []) {
      const row = hulls.get(id);
      if (!row?.warheadModuleIds.size || row.side !== side) continue;
      for (const response of group.captain?.responses || []) {
        const flight = response.orders?.flight;
        const legs = flight?.mode === "sequence" ? flight.legs || [] : [flight];
        legs.forEach((leg, index) => {
          if (leg?.mode !== "strike") return;
          const order = { leg: index, fusePolicy: policy,
            arm: leg.arm ?? (policy === "strike-armed-v1" ? "terminal" : null),
            armRange: leg.armRange ?? (policy === "strike-armed-v1" ? 100 : null),
            ...pick(leg, ["contactId", "targetId", "target", "horizon", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "duration"]) };
          if (row.strikes.some(r => r.source === "prepared-captain-response" &&
              r.responseId === response.id && JSON.stringify(r.order) === JSON.stringify(order))) return;
          append(row, "strikes", { observedAt: at, source: "prepared-captain-response", responseId: response.id,
            when: response.when ?? null, order, status: "authored alternative; not an executed flight or arming receipt" }, limits.strikes);
        });
      }
    }
  }
  function observeEvent(event, origin = 0) {
    const time = origin + event.time;
    const pulseKey = `${event.timeOrigin ?? origin}:${event.pulseId}`;
    if (event.type === "fire" && event.pulseId && [event.originX, event.originY].every(Number.isFinite)) {
      if (pulseOrigins.size >= 100000) throw new Error("Payload audit capacity exceeded.");
      pulseOrigins.set(pulseKey, { x: event.originX, y: event.originY });
    }
    const outcome = /warhead|blast|proximity/.test(event.type);
    const id = outcome ? event.actorId ?? event.shipId : event.bodyId ?? event.shipId ?? event.actorId;
    const module = event.moduleId && modules.get(event.moduleId);
    const carrier = module?.carriers.filter(c => c.at <= time).at(-1)?.hullId;
    const row = hulls.get(id) ?? (carrier && hulls.get(carrier));
    if (!row || !Number.isFinite(time)) return;
    const key = JSON.stringify([event.type, time, id, event.moduleId, event.pulseId]);
    const source = pulseOrigins.get(pulseKey);
    const range = source && event.targetPose &&
      [source.x, source.y, event.targetPose.x, event.targetPose.y].every(Number.isFinite) ?
      Math.hypot(source.x - event.targetPose.x, source.y - event.targetPose.y) : null;
    const damageKey = `${time}:${id}:${event.moduleId}:${event.actorId}`;
    if (event.type === "module-damage") moduleDamage.set(event.moduleId, { key: damageKey, pulseId: event.pulseId, rangeKm: range });
    if (eventKeys.has(key)) {
      const prior = eventRecords.get(key);
      if (prior && range !== null) prior.rangeKm = range;
      const hit = event.type === "module-destroyed" && moduleDamage.get(event.moduleId);
      if (prior && hit?.key === damageKey) { prior.rangeKm = hit.rangeKm; prior.pulseId = hit.pulseId; prior.weapon = "laser"; }
      return;
    }
    if (eventKeys.size >= 100000) throw new Error("Payload audit capacity exceeded.");
    eventKeys.add(key);
    const detail = { time, type: event.type, hullId: id, ...pick(event, [
      "actorId", "moduleId", "module", "pulseId", "damage", "energy", "beforeHp", "hp", "cause", "reason",
      "trigger", "fuseMode", "nearestOpposingId", "actualMissDistance", "withinBlast", "blastRadius",
      "arm", "mode", "contactId", "armRange", "targetId", "armedAt", "affectedBodyIds"]) };
    detail.sourceSide = event.side ?? (typeof event.actorId === "string" && /^[ab]-/.test(event.actorId) ? event.actorId[0] : null);
    detail.weapon = event.pulseId ? "laser" : event.cause === "blast" ? "warhead-blast" :
      ["module-destroyed", "module-damage"].includes(event.type) && event.actorId && event.actorId !== id && !event.cause ?
        "laser" : event.cause ?? null;
    detail.rangeKm = range;
    detail.rangeBasis = "retained pulse emission origin to exact recorded interception pose; null when unavailable";
    if (["module-damage", "module-destroyed", "damage", "kill", "drive-burnout"].includes(event.type)) {
      if (row.damage.length < limits.events) eventRecords.set(key, detail);
      append(row, "damage", detail, limits.events);
    } else if (/warhead|blast|proximity/.test(event.type)) {
      if (row.outcomes.length < limits.events) eventRecords.set(key, detail);
      append(row, "outcomes", detail, limits.events);
    }
  }
  function snapshot() {
    const rows = [...hulls.values()].map(row => {
      const { warheadModuleIds, jammerModuleIds, deceiverModuleIds, latestKey, latest, latestFit, fitChangeTotal, totals, ...result } = row;
      return { ...result, firstAt: finite(row.firstAt), lastAt: finite(row.lastAt),
        finalFit: latestFit, fitChangeCoverage: { total: fitChangeTotal, omitted: fitChangeTotal - row.fitChanges.length },
        warheadModuleIds: [...warheadModuleIds], jammerModuleIds: [...jammerModuleIds],
        deceiverModuleIds: [...deceiverModuleIds],
        timeline: { rows: [...row.timeline].sort((a, b) => a.from - b.from), total: totals.timeline, omitted: totals.timeline - row.timeline.length },
        damage: { rows: [...row.damage].sort((a, b) => a.time - b.time), total: totals.damage, omitted: totals.damage - row.damage.length },
        outcomes: { rows: [...row.outcomes].sort((a, b) => a.time - b.time), total: totals.outcomes, omitted: totals.outcomes - row.outcomes.length },
        strikes: { rows: row.strikes, total: totals.strikes, omitted: totals.strikes - row.strikes.length } };
    });
    return { payloads: { version: 1, access: "operator-only post-match truth diagnostic",
      units: { time: "absolute simulated seconds", range: "km", headings: "world-frame radians" },
      coverage: { frames, maxNativeFrameGapSeconds: maxFrameGap,
        omittedMeasurementPublications, measurementAgeWindowSeconds: 180,
        timeline: "sampled state transitions; interval endpoints are samples, not exact on/off epochs",
        detections: "first surviving published measurement with a 3-sigma geometric match; firstUniqueRangedTrack also requires a unique targeter candidate; earlier overwritten measurements and true source identity are unavailable",
        damage: "native aggregate-energy receipts plus retained per-module HP receipts when a truth ledger exists",
        missingDetection: "null is unavailable/unassociated, not proof of invisibility",
        limits },
      modules: [...modules.values()].filter(m => rows.some(r => r.warheadModuleIds.length &&
        m.carriers.some(c => c.hullId === r.hullId))).map(({ lastHull, historyThrough, historyLast, carrierCount, ...m }) =>
        ({ ...m, omittedCarriers: Math.max(0, carrierCount - m.carriers.length) })),
      hulls: rows.filter(r => r.warheadModuleIds.length) },
      jammers: { version: 1, access: "operator-only post-match truth diagnostic",
        scope: "deceiver-equipped hulls, including capable-but-never-jammed hardware; jammedSamples counts positive jam source samples",
        noiseBasis: "pooled delivered receiver noise floors (thermal=1); no attribution to an individual jammer",
        noiseCoverage: "surviving published measurement updates, not every detector call or admitted readout",
        omittedNoisePublications, receiverNoise: [...noise.values()], hulls: rows.filter(r => r.deceiverModuleIds.length) } };
  }
  return { observeFrame, observeWorld, observeEvent, observeAuthored, enrich: event => observeEvent(event), snapshot };
}
module.exports = { payloadAudit, limits };
