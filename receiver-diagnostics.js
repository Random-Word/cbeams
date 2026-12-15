(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const api = factory(
    isNode ? require("./play-commands-core.js") : root.CbeamsPlayCommandsCore,
    isNode ? require("./ordinary-rules.js") : root.CbeamsOrdinaryRules,
    isNode ? require("./contact-targeting.js") : root.ContactTargeting,
    isNode ? require("./json-snapshot.js") : null
  );
  if (isNode) module.exports = api;
  else root.CbeamsReceiverDiagnostics = api;
})(typeof globalThis === "object" ? globalThis : this, function (Commands, OrdinaryRules, Targeting, Snap) {
  "use strict";
  const quoteText = s => Snap ? Snap.quoteText(s) : `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const keyText = v => Snap ? Snap.formatScalar(v) :
    v === null ? "null" : v === undefined ? "undefined" : typeof v === "string" ? quoteText(v) :
    typeof v === "number" ? (Number.isFinite(v) ? String(v) : "null") : typeof v === "boolean" ? String(v) :
    Array.isArray(v) ? `[${v.map(keyText).join(",")}]` :
    `{${Object.keys(v).filter(k => v[k] !== undefined).map(k => `${quoteText(k)}:${keyText(v[k])}`).join(",")}}`;
  const finite = x => typeof x === "number" && Number.isFinite(x);
  const r1 = n => finite(n) ? Math.round(n * 10) / 10 : null;
  const acquisitionFreshSeconds = 30;
  const operational = (ship, type) => ship.inventory?.some(m => m.type === type && m.hp > 0 && !m.payloadId);
  const measurementEpoch = c => c.measurementEpoch ?? c.measurement?.epoch ?? c.provenance?.observedAt ?? c.exposureAt ?? c.epoch;
  const measurementChannel = c => {
    if (typeof c?.channel === "string") return c.channel;
    const scanId = c?.measurement?.scanId ?? c?.scanId;
    const channel = typeof scanId === "string" ? scanId.split(":").at(-1) : null;
    return channel === "scout" || channel === "targeter" || channel === "flash" ? channel : null;
  };
  const contactAge = (view, c) => finite(measurementEpoch(c)) && finite(view.time) ? Math.max(0, view.time - measurementEpoch(c)) : null;
  const ageState = age => age === null ? "unknown" : age <= 10 ? "current" : age <= 180 ? "aging" : "stale";
  const viewJamCeiling = view => view.rules.sensing?.jamCeiling ??
    OrdinaryRules.law.spectralLaw.jamCeiling;

  function cueDirection(own, contact, time, observedAt = contact.measurementEpoch ?? contact.measurement?.epoch ??
      contact.provenance?.observedAt ?? contact.epoch) {
    if (contact.kind === "bearing") {
      const bearing = contact.bearing ?? contact.angle, sigma = contact.bearingSigma ?? contact.sigma;
      return finite(bearing) ? { bearing, sigma: finite(sigma) ? 3 * sigma : null, rangeKm: null } : null;
    }
    if (![contact.x, contact.y].every(finite)) return null;
    const dt = time - (contact.stateEpoch ?? contact.epoch ?? observedAt ?? time), age = time - (observedAt ?? time);
    const dx = contact.x + (contact.vx || 0) * dt - own.x, dy = contact.y + (contact.vy || 0) * dt - own.y;
    const rangeKm = Math.hypot(dx, dy), sigmaKm = (contact.positionSigma || 0) + (contact.velocitySigma || 0) * age;
    const direction = { bearing: Math.atan2(dy, dx), sigma: finite(contact.positionSigma) && finite(contact.velocitySigma) ?
      Math.atan2(3 * sigmaKm, rangeKm) : null, rangeKm, sigmaKm };
    const p = contact.covariance;
    if (Array.isArray(p) && p.length === 4 && p.every(row => Array.isArray(row) && row.length === 4 && row.every(finite))) {
      const elapsed = Math.max(0, dt);
      const xx = p[0][0] + elapsed * (p[0][2] + p[2][0]) + elapsed ** 2 * p[2][2];
      const xy = p[0][1] + elapsed * (p[0][3] + p[2][1]) + elapsed ** 2 * p[2][3];
      const yy = p[1][1] + elapsed * (p[1][3] + p[3][1]) + elapsed ** 2 * p[3][3];
      const variance = (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2;
      if (variance >= 0) {
        const radius = 3 * Math.sqrt(variance);
        direction.sigma = radius >= rangeKm ? Math.PI : Math.asin(radius / rangeKm);
      }
    }
    return direction;
  }

  function contactDirection(view, ship, c) {
    if (c.kind === "bearing") {
      const bearing = c.bearing ?? c.angle;
      const sigma = c.bearingSigma ?? c.sigma;
      return finite(bearing) ? { bearing, sigma: finite(sigma) ? 3 * sigma : null, rangeKm: null } : null;
    }
    if (![c.x, c.y].every(finite)) return null;
    const dt = view.time - (c.stateEpoch ?? c.epoch ?? measurementEpoch(c) ?? view.time), age = contactAge(view, c) ?? 0;
    const x = c.x + (c.vx || 0) * dt - ship.x, y = c.y + (c.vy || 0) * dt - ship.y, range = Math.hypot(x, y);
    return { bearing: Math.atan2(y, x), sigma: finite(c.positionSigma) && finite(c.velocitySigma) ?
      Math.atan2(3 * (c.positionSigma + c.velocitySigma * age), range) : null,
      rangeKm: range, sigmaKm: (c.positionSigma || 0) + (c.velocitySigma || 0) * age };
  }

  function apertureCoverage(apertures, direction) {
    const active = apertures.filter(a => a.status === "active");
    if (!direction || !active.length) return { covering: [], best: null, active: active.length };
    const rows = active.map(a => {
      const offset = a.width >= 2 * Math.PI - 1e-9 || !finite(a.heading) ? 0 :
        Math.abs(Math.atan2(Math.sin(direction.bearing - a.heading), Math.cos(direction.bearing - a.heading)));
      return { moduleId: a.moduleId, offsetRad: +offset.toFixed(3), halfWidthRad: +(a.width / 2).toFixed(3),
        covers: direction.sigma !== null && (a.width >= 2 * Math.PI - 1e-9 || offset + direction.sigma <= a.width / 2 + 1e-9) };
    });
    return { covering: rows.filter(r => r.covers).map(r => r.moduleId), active: active.length,
      best: rows.sort((a, b) => Number(b.covers) - Number(a.covers) || (a.offsetRad - a.halfWidthRad) - (b.offsetRad - b.halfWidthRad))[0] };
  }

  function defaultEngagementContacts(view, ship) {
    const owner = ship.contactPictureOwnerId ?? ship.id;
    return (view.contacts || []).filter(c => !c.mergedInto && !c.supersededBy &&
      (c.ownerId ?? c.receiverId ?? (view.scope === "receiver" ? owner : null)) === owner &&
      finite(c.deliveredAt) && c.deliveredAt <= view.time &&
      finite(measurementEpoch(c)) && measurementEpoch(c) <= view.time);
  }

  function defaultCanonicalContact(view, id, ownerId = null) {
    if (id === undefined || id === null) return null;
    const contacts = (view.contacts || []).filter(c => !c.mergedInto && !c.supersededBy &&
      (!finite(c.deliveredAt) || c.deliveredAt <= view.time) &&
      (!finite(measurementEpoch(c)) || measurementEpoch(c) <= view.time) &&
      (!finite(c.stateEpoch ?? c.epoch) || (c.stateEpoch ?? c.epoch) <= view.time) &&
      (ownerId === null || (c.ownerId ?? c.receiverId ?? (view.scope === "receiver" ? ownerId : null)) === ownerId));
    return contacts.find(c => c.id === id) || null;
  }

  function sensorApertures(view, ship, command = {}, helpers = {}) {
    const canonical = helpers.canonicalContact || defaultCanonicalContact;
    const engagement = helpers.engagementContacts || defaultEngagementContacts;
    const patch = (command.groups || []).findLast(g => g.shipIds?.includes(ship.id) && g.systems?.sensor);
    const hull = Commands.mergeMission(ship.systems?.sensor, patch?.systems?.sensor || {});
    const groups = patch ? hull.groups || [] : ship.effectiveSensors || hull.groups || [];
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    let auto;
    return (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0 && !m.payloadId).map(m => {
      const group = groups.find(g => g.moduleIds?.includes(m.id)) || groups.find(g => !g.moduleIds);
      const s = Targeting.withPinFallback(group || hull, view.time, "sensor");
      const row = { moduleId: m.id, ...(group?.id ? { groupId: group.id } : {}), mode: s.mode ?? null };
      const status = s.mode === "off" || s.schedule?.duty === 0 ? "off" : s.active !== true ? "passive-only" : "active";
      const authored = (s.mode === "track" || s.mode === "auto") && !!s.targetId;
      if (authored || s.mode === "auto") {
        row.cueOwner = Commands.moduleOwner(ship, m, authored ? "targetId" : "mode", patch, view.time);
        row.effectiveWriter = Commands.ownerLabel(row.cueOwner);
      }
      let heading = s.heading, width = s.width ?? 2 * Math.PI, cue = null;
      if (authored) {
        cue = canonical(view, s.targetId, helpers.canonicalContact ? ship.id : ship.contactPictureOwnerId ?? ship.id);
        const body = (view.bodies || []).find(b => b.id === s.targetId);
        row.authoredCue = true;
        if (!cue && !body) return { ...row, status: "cue-not-on-receiver", cue: s.targetId, cueStatus: "unresolved", width };
        row.cueStatus = cue ? (Targeting.expired(cue, view.time) ? "stale-pinned" : "delivered") : "public-body";
        const q = cue || body, age = view.time - (q.stateEpoch ?? q.epoch ?? view.time);
        heading = q.kind === "bearing" ? q.bearing ?? q.angle : Math.atan2(q.y + (q.vy || 0) * age - ship.y, q.x + (q.vx || 0) * age - ship.x);
      } else if (s.mode === "auto") {
        if (auto === undefined) auto = Targeting.autoTrack(engagement(view, ship), ship.layer ?? 0, view.time) ?? null;
        cue = auto;
        row.cueStatus = cue ? "delivered" : "search";
        if (cue) {
          width = Math.min(width, s.focusWidth || .7);
          heading = Targeting.pointAt(ship, s, cue, view.time).heading;
        }
      }
      return { ...row, status, ...(finite(heading) ? { heading: wrap(heading) } : {}), width,
        ...(authored ? { cue: s.targetId } : cue ? { cue: cue.id } : {}) };
    });
  }

  function cueCard(view, ship, helpers) {
    const layer = ship.layer ?? 0, contacts = helpers.engagementContacts(view, ship).filter(c => (c.layer ?? 0) === layer);
    const now = view.time;
    const apertures = sensorApertures(view, ship, {}, helpers);
    const retired = helpers.retiredContacts?.(ship);
    const origin = c => c?.origin?.observerId ?? c?.measurement?.originReceiverId ?? c?.sensorSourceId ?? c?.sourceId ?? null;
    const state = (c, freshFor) => !c || (c.layer ?? 0) !== layer ? "none" : c.retiredAt != null || Targeting.expired(c, now) ||
      (contactAge(view, c) ?? Infinity) > freshFor ? "stale" :
      c.kind === "bearing" ? "bearing-only" : [c.x, c.y].every(finite) ? "ranged" : "none";
    const fields = (part, type, targetId = part.targetId, width = part.width) => ({
      mode: part.mode ?? null, targetId: targetId ?? null,
      ...(type === "sensor" ? { width: finite(width) ? +width.toPrecision(6) : null, active: part.active === true } : { enabled: part.enabled !== false }),
      ...(part.pinExpiresAt != null && { pinExpiresAt: part.pinExpiresAt }),
    });
    const card = { shipId: ship.id, sensor: [], laser: [] };
    for (const m of ship.inventory || []) {
      if (m.hp <= 0 || m.payloadId || m.type !== "sensor" && m.type !== "laser") continue;
      const installed = Commands.moduleSettings(ship, m);
      const effective = Targeting.withPinFallback(installed, now, m.type), fallback = effective !== installed;
      const sensor = m.type === "sensor", aperture = sensor && apertures.find(a => a.moduleId === m.id);
      const targetId = aperture ? aperture.cue ?? effective.targetId : effective.targetId;
      const cue = helpers.canonicalContact(view, targetId, ship.id) ?? retired?.[targetId];
      const age = cue ? contactAge(view, cue) : null;
      const freshFor = sensor ? 180 : Math.min(effective.maxEvidenceAge ?? 180, effective.firePolicy === "eliminate" ? 180 : 8);
      const writer = Commands.moduleOwner(ship, m, installed.targetId && ["track", "auto"].includes(installed.mode) ? "targetId" : "mode");
      const rangeQualified = state(cue, freshFor);
      const row = { standing: fields(ship.standingCues?.[m.id] ?? installed, m.type),
        effective: fields(effective, m.type, targetId, aperture?.width), effectiveWriter: Commands.ownerLabel(writer),
        rangeQualified, measurementAgeSeconds: r1(age),
        autoFallbackActive: fallback };
      if (sensor) {
        row.originObserverId = origin(cue);
        let echoAt = -Infinity;
        if (cue) for (const c of contacts) {
          if (origin(c) !== ship.id || measurementChannel(c) !== "targeter" ||
              !((c.measurement?.sensorModuleIds ?? c.sensorModuleIds)?.includes(m.id) || c.exposureId?.startsWith(`${m.id}:`)) ||
              !(Targeting.matches(c, cue.id) || Targeting.matches(cue, c.id))) continue;
          echoAt = Math.max(echoAt, measurementEpoch(c));
        }
        row.lastOwnEchoAgeSeconds = r1(now - echoAt);
      } else {
        row.mismatch = !!(["track", "auto"].includes(effective.mode) && targetId &&
          (rangeQualified === "bearing-only" || rangeQualified === "stale") &&
          contacts.some(c => c.kind === "track" && state(c, freshFor) === "ranged"));
      }
      const key = keyText(row), rows = card[m.type];
      const same = rows.find(entry => entry.key === key);
      if (same) same.moduleIds.push(m.id);
      else rows.push({ key, moduleIds: [m.id], ...row });
    }
    for (const row of [...card.sensor, ...card.laser]) delete row.key;
    return card;
  }

  const noiseReports = new WeakMap();
  function ownNoiseReports(view, ship) {
    if (!noiseReports.has(view)) {
      const byReceiver = new Map();
      for (const c of view.contacts || []) {
        // Incidence-bearing updates can retain a prior readout's scalar without measuring noise again.
        if (!["scout", "targeter", "flash"].includes(measurementChannel(c))) continue;
        const owner = c.ownerId ?? c.receiverId ?? (view.scope === "receiver" ? view.own[0]?.id : null);
        const source = c.measurement?.originReceiverId ?? c.sensorSourceId ?? c.measurement?.sourceId ?? c.sourceId ?? c.origin?.observerId;
        if (!owner || source !== owner || !finite(c.measuredNoise) || c.measuredNoise < 1 ||
          !finite(measurementEpoch(c)) || !finite(c.deliveredAt) || c.deliveredAt > view.time ||
          measurementEpoch(c) > view.time) continue;
        if (!byReceiver.has(owner)) byReceiver.set(owner, []);
        byReceiver.get(owner).push(c);
      }
      noiseReports.set(view, byReceiver);
    }
    return noiseReports.get(view).get(ship.id) || [];
  }

  function activeEchoBeams(view, ship, helpers = {}) {
    const law = view.rules.sensing;
    if (!law) return [];
    const active = sensorApertures(view, ship, {}, helpers).filter(a => a.status === "active");
    return active.map(a => {
      const count = active.filter(b => b.groupId === a.groupId && b.width === a.width && b.heading === a.heading).length;
      const module = ship.inventory.find(m => m.id === a.moduleId);
      const duty = Commands.moduleSettings(ship, module).schedule?.duty ?? law.targeterDuty ?? .85;
      const gain = Math.min(law.maxGain ?? 8, 2 * Math.PI / Math.max(law.gainFloorWidth ?? .05, a.width));
      const coefficient = law.reflection * law.moduleCrossSection * 8 * law.activeReferenceKm ** 2 *
        gain ** 2 * count ** 2 * duty * law.signalScale * (law.sensorPower / 10);
      return { coefficient, gain, moduleId: a.moduleId, heading: a.heading, width: a.width,
        reach: (coefficient / law.minSNR) ** .25 };
    }).filter(row => finite(row.reach)).sort((a, b) => b.reach - a.reach);
  }

  function jammedEchoReference(view, ship, noise, contact, helpers = {}) {
    const beams = activeEchoBeams(view, ship, helpers);
    const direction = contact && cueDirection(ship, contact, view.time, measurementEpoch(contact));
    const coverage = contact && contactDirection(view, ship, contact);
    const covers = beam => apertureCoverage([beam], coverage).covering.length > 0;
    const best = beams.find(covers) || beams[0];
    if (!best) return null;
    return { moduleId: best.moduleId, assumedLiveTargetModules: 8,
      thermalOnlyKm: r1(best.reach), burnThroughKm: r1(best.reach / noise ** .25),
      measuredNoiseMultiple: noise, targetId: contact?.id ?? null, targetRangeKm: direction?.rangeKm ?? null,
      targetCoverage: !coverage || coverage.sigma === null ? "unknown" :
        covers(best) ? "uncertainty-contained" : "not-contained",
      targetWithinReference: direction?.rangeKm > 0 ? direction.rangeKm <= best.reach / noise ** .25 : null,
      referenceEchoSNR: direction?.rangeKm > 0 ? best.coefficient / (direction.rangeKm ** 4 * noise) : null,
      threshold: view.rules.sensing?.minSNR ?? null,
      basis: "Conditional eight-live-module reflector, own current beam/duty, reported noise held fixed. Not jammer range, actual target hardware/current echo SNR, occlusion or a promised detection. Changing windows can change noise." };
  }

  const receiverNoiseCache = new WeakMap();
  function buildReceiverNoiseDiagnostic(view, ship, helpers = {}) {
    const canonical = helpers.canonicalContact || defaultCanonicalContact;
    const engagement = helpers.engagementContacts || defaultEngagementContacts;
    const reports = ownNoiseReports(view, ship), fresh = reports.filter(c => contactAge(view, c) <= acquisitionFreshSeconds);
    const elevated = fresh.filter(c => c.measuredNoise > 1).sort((a, b) =>
      b.measuredNoise - a.measuredNoise || measurementEpoch(b) - measurementEpoch(a));
    const latest = elevated[0];
    if (!latest) return null;
    const ceiling = 1 + viewJamCeiling(view), noise = latest.measuredNoise;
    const jamBands = fresh.filter(c => c.kind === "bearing" && finite(c.bearing ?? c.angle) &&
      c.bands?.deceiver?.state === "present" && finite(c.bands.deceiver.epoch) &&
      c.bands.deceiver.epoch === measurementEpoch(c));
    const sources = jamBands.slice(0, 2).map(c => ({ localId: c.id, type: "deceiver-band-return",
      bearingRad: c.bearing ?? c.angle, sigmaRad: c.bearingSigma ?? c.sigma ?? null,
      observedAt: measurementEpoch(c), ageSeconds: contactAge(view, c),
      bandObservedAt: c.bands.deceiver.epoch, rangeKm: null }));
    const liveSensor = operational(ship, "sensor"), active = sensorApertures(view, ship, {}, helpers).filter(a => a.status === "active");
    const local = engagement(view, ship).filter(c => contactAge(view, c) !== null &&
      contactAge(view, c) <= acquisitionFreshSeconds && (c.layer ?? 0) === (ship.layer ?? 0));
    const target = local.find(c => c.kind === "track") ||
      local.find(c => c.kind === "bearing" && !jamBands.includes(c));
    const direction = target && contactDirection(view, ship, target), actions = [];
    const ranging = jammedEchoReference(view, ship, noise, target, helpers);
    if (liveSensor && active.length && operational(ship, "drive")) actions.push({ action: "close-to-reference-burn-through",
      shipId: ship.id, targetId: target?.id ?? null, referenceDistanceKm: ranging?.burnThroughKm ?? null,
      qualification: "Use the conditional current-beam echo distance in ranging; target range may be unknown. This is not a jammer range or a safe route." });
    const width = Math.min(2 * Math.PI, Math.max(view.rules.sensing?.gainFloorWidth ?? .05,
      2 * (direction?.sigma ?? Math.PI)));
    if (liveSensor && direction && sources.length && sources.every(s => finite(s.sigmaRad) &&
      Math.abs(Math.atan2(Math.sin(direction.bearing - s.bearingRad), Math.cos(direction.bearing - s.bearingRad))) >
        width / 2 + 3 * s.sigmaRad)) actions.push({ action: "reject-off-axis-jam",
      shipId: ship.id, moduleId: active[0]?.moduleId ?? sensorApertures(view, ship, {}, helpers)[0]?.moduleId,
      targetId: target.id, headingRad: direction.bearing, widthRad: width,
      qualification: "Keep the target uncertainty inside and delivered jam bearings outside the receive window; retain explicit groups. In-window jam is not rejected by narrowing." });
    if (view.scope === "commander" && direction) {
      const helper = view.own.find(s => {
        const cue = s.id !== ship.id && s.alive !== false && s.layer === ship.layer &&
          operational(s, "sensor") && canonical(view, target.id, s.id);
        return cue && contactAge(view, cue) !== null && contactAge(view, cue) <= acquisitionFreshSeconds &&
          Math.abs((s.x - ship.x) * Math.sin(direction.bearing) -
            (s.y - ship.y) * Math.cos(direction.bearing)) > 1;
      });
      if (helper) actions.push({ action: "off-axis-acquisition", shipId: helper.id,
        targetId: canonical(view, target.id, helper.id).id,
        baselineKm: Math.hypot(helper.x - ship.x, helper.y - ship.y),
        qualification: "Cue this surviving off-axis sensor using its own delivered address; fresh associated rays and a qualified cross-fix or delivered ranged relay are still required." });
    }
    for (const payload of view.own.filter(s => s.alive !== false && operational(s, "warhead") && operational(s, "drive"))) {
      const c = target && canonical(view, target.id, payload.id);
      const sigma = c?.kind === "track" ? Commands.strikePositionSigma(c, view.time, view.rules.sensing?.assumedAcceleration) : null;
      if (c && contactAge(view, c) <= acquisitionFreshSeconds && finite(sigma) &&
        sigma <= (view.rules.blastRadius ?? 12)) actions.push({ action: "qualified-payload-estimate", shipId: payload.id,
        targetId: c.id, positionSigmaKm: sigma, qualification: "Delivered ranged estimate only; validate/preview strike, arming and clearance separately." });
      if (actions.length >= 4) break;
    }
    return { shipId: ship.id, status: !liveSensor ? "no-live-sensor" : noise >= ceiling ? "jam-saturated-receiver" : "elevated-receiver-noise",
      noiseMultiple: noise, ceilingMultiple: ceiling, observedAt: measurementEpoch(latest), ageSeconds: contactAge(view, latest),
      moduleIds: (latest.measurement?.sensorModuleIds ?? latest.sensorModuleIds ?? []).slice(0, 4),
      sources, omittedSources: Math.max(0, jamBands.length - 2),
      ranging,
      rangedLaserSolution: !operational(ship, "laser") ? "no-live-laser" : local.some(c => c.kind === "track" &&
        contactAge(view, c) <= 8) ? "range-present-other-fire-gates-unassessed" : "blocked-no-fresh-qualified-range",
      actions: actions.slice(0, 4), omittedActions: Math.max(0, actions.length - 4),
      recovery: !liveSensor ? "No local ranging hardware remains; use only qualified delivered relays and surviving hardware." :
        "Inspect ranging for conditional burn-through; close if propelled, reject off-axis jam only while retaining target coverage, or use an available off-axis sensor. Designation is not range.",
      basis: "Highest retained own original-measurement floor within 30s (thermal=1), not a live meter or relayed floors. Home-on-jam excludes its own source from passive noise; low noise does not prove no jam. Same-epoch deceiver-band bearings are hypotheses, not jammer identities/ranges or pooled-noise attribution.",
      sourceDetails: { kind: "contact", shipId: ship.id, facet: "full" },
      inspect: { kind: "ship", id: ship.id, facet: "noise" } };
  }

  function receiverNoiseDiagnostic(view, ship, helpers = {}) {
    if (!receiverNoiseCache.has(view)) receiverNoiseCache.set(view, new Map());
    const cache = receiverNoiseCache.get(view);
    if (!cache.has(ship.id)) cache.set(ship.id, buildReceiverNoiseDiagnostic(view, ship, helpers));
    return cache.get(ship.id);
  }

  function captainNoiseView(packet) {
    const aliases = packet.intelligence?.contactAliases || {};
    const seen = new Map();
    for (const c of packet.contacts || []) {
      if (c.supersededBy || c.mergedInto || aliases[c.id]) continue;
      if (finite(c.deliveredAt) && c.deliveredAt > packet.time ||
          finite(measurementEpoch(c)) && measurementEpoch(c) > packet.time) continue;
      const key = !c.origin && c.ownerId === undefined && c.receiverId === undefined ? keyText(c) :
        keyText([c.ownerId ?? c.receiverId ?? null, c.origin ? [c.origin.observerId, c.origin.trackId] : c.id]);
      const old = seen.get(key);
      if (!old || (measurementEpoch(c) ?? -Infinity) > (measurementEpoch(old) ?? -Infinity)) seen.set(key, c);
    }
    const contacts = [...seen.values()].map(c => {
      const epoch = measurementEpoch(c), age = finite(epoch) && finite(packet.time) ? Math.max(0, packet.time - epoch) : null;
      return { ...c, evidenceAge: age, stale: age === null || age > 180, status: age === null ? "stale" : ageState(age) };
    });
    return { scope: "receiver", source: packet, own: [{ ...packet.own, alive: true }], time: packet.time,
      bodies: packet.bodies || [], contacts, rules: packet.public?.rules || {} };
  }

  return {
    measurementEpoch, measurementChannel, contactAge, ageState, viewJamCeiling,
    cueDirection, contactDirection, apertureCoverage, sensorApertures, cueCard,
    ownNoiseReports, activeEchoBeams, jammedEchoReference, receiverNoiseDiagnostic,
    captainNoiseView
  };
});
