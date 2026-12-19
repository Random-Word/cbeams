(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./wake-rules.js") : root.CbeamsWakeRules);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayStateSituation = api;
})(typeof globalThis === "object" ? globalThis : this, function (WakeRules) {
  "use strict";
  function create(ctx, deps) {
function updatePlanningMemory(current, previous) {
    if (current.identity.scope !== "commander") return current;
    const same = previous?.snapshotId === current.snapshotId;
    if (current.review && previous?.review && current.review.turn === previous.review.turn)
      Object.assign(current.review, ctx.pick(previous.review, ["warnings", "previousWarnings"]
        .filter(key => previous.review[key] !== undefined)));
    const missions = (ship, sensor = null) => JSON.stringify((ship.modules || [])
      .filter(m => sensor === null || (m[1] === "sensor") === sensor).map(m => [m[0], m[4]])
      .sort((a, b) => a[0].localeCompare(b[0])));
    const withoutSensor = systems => Object.fromEntries(Object.entries(systems || {}).filter(([key]) => key !== "sensor"));
    const jamSignature = ships => JSON.stringify(ships.map(s => [s.id, s.state.systems?.deceiver,
      (s.modules || []).filter(m => m[1] === "deceiver").map(m => [m[0], m[4]])]));
    const jamUnchanged = jamSignature(current.ships) === jamSignature(previous?.ships || []);
    for (const ship of current.ships) {
      const old = previous?.ships?.find(s => s.id === ship.id);
      const state = ship.state, sameFlight = old && JSON.stringify(old.state.program) === JSON.stringify(state.program),
        unchanged = sameFlight && JSON.stringify(old.state.systems) === JSON.stringify(state.systems) &&
          missions(old) === missions(ship);
      state.orderChangedAt = same || unchanged ? old?.state.orderChangedAt ?? null : old ? current.epoch : null;
      state.coastingSince = ["coasting", "complete-coasting", "failed"].includes(state.status) ?
        state.coastingSince ?? (sameFlight ? old?.state.coastingSince : null) ?? current.epoch : null;
      const sensorOnly = sameFlight && missions(old, false) === missions(ship, false) &&
        JSON.stringify(old.modules.filter(m => m[1] === "sensor").map(m => [m[0], m[2] > 0])) ===
          JSON.stringify(ship.modules.filter(m => m[1] === "sensor").map(m => [m[0], m[2] > 0])) &&
        JSON.stringify(withoutSensor(old.state.systems)) === JSON.stringify(withoutSensor(state.systems)) &&
        (JSON.stringify(old.state.systems?.sensor) !== JSON.stringify(state.systems?.sensor) ||
          missions(old, true) !== missions(ship, true));
      for (const row of state.sensing || []) {
        const before = old?.state.sensing?.find(r => r.contactId === row.contactId);
        if (!before) continue;
        if (same || current.epoch === previous.epoch) {
          row.windows = before.windows; row.since = before.since; continue;
        }
        const sameGeometry = row.anchor === before.anchor && ctx.finite(row.x) && ctx.finite(row.y) &&
          Math.hypot(row.x - before.x, row.y - before.y) <= 10 &&
          ctx.finite(row.bearing) && ctx.finite(before.bearing) && Math.abs(Math.atan2(
            Math.sin(row.bearing - before.bearing), Math.cos(row.bearing - before.bearing))) <= .2;
        if (sensorOnly && jamUnchanged && sameGeometry && row.rangedAt <= before.rangedAt) {
          row.windows = Math.min(99, (before.windows || 0) + 1);
          row.since = before.since ?? previous.epoch;
        }
      }
    }
    for (const site of current.boardSites || []) {
      const old = previous?.boardSites?.find(s => s.bodyId === site.bodyId);
      site.lastCoveredEpoch = site.coverage.receivers.length ? current.epoch : old?.lastCoveredEpoch ?? null;
      site.lastMeasurementEpoch = site.lastMeasurementEpoch ?? old?.lastMeasurementEpoch ?? null;
    }
    return current;
  }
function planningSensing(view, ship) {
    const apertures = ctx.sensorApertures(view, ship).filter(a => a.status === "active");
    if (!apertures.length || ship.alive === false) return [];
    const anchor = (ship.layer ?? 0) === 0 ? [...view.bodies].sort((a, b) =>
      Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y))[0] : null;
    return ctx.engagementContacts(view, ship).filter(c => ["bearing", "track"].includes(c.kind) &&
      (c.layer ?? 0) === (ship.layer ?? 0)).map(c => {
      const direction = ctx.contactDirection(view, ship, c);
      const cued = apertures.some(a => a.cue && ctx.matchesContact(c, a.cue));
      const covers = direction && apertures.some(a => a.width >= 2 * Math.PI - 1e-9 || ctx.finite(a.heading) &&
        Math.abs(Math.atan2(Math.sin(direction.bearing - a.heading), Math.cos(direction.bearing - a.heading))) <= a.width / 2);
      return { c, direction, cued, covers };
    }).filter(row => row.cued || row.covers).sort((a, b) => Number(b.cued) - Number(a.cued) ||
      ctx.measurementEpoch(b.c) - ctx.measurementEpoch(a.c)).slice(0, 3).map(({ c, direction }) => ({
      contactId: c.id, rangedAt: c.kind === "track" ? ctx.measurementEpoch(c) ?? -1 : -1,
      bearing: direction?.bearing ?? null, anchor: anchor?.id ?? null,
      x: anchor ? ship.x - anchor.x : ship.x, y: anchor ? ship.y - anchor.y : ship.y,
      windows: 0, since: null }));
  }
function sensingStagnationWarning(view, context, clock) {
    const rows = (context.current?.ships || []).flatMap(ship => (ship.state.sensing || [])
      .filter(row => row.windows >= 3).map(row => ({ shipId: ship.id, contactId: row.contactId,
        windows: row.windows, since: row.since,
        inspect: { kind: "contact", id: row.contactId, shipId: ship.id, facet: "acquisition" } })));
    if (!rows.length) return null;
    return { code: "SENSING_STAGNATION", blocking: false, count: rows.length, rows: rows.slice(0, 2), omitted: Math.max(0, rows.length - 2),
      message: "Repeated sensor-only edits at essentially unchanged site-relative geometry produced no newer delivered range. Re-cueing or widening alone has not recovered acquisition.",
      objectiveSlackSeconds: ctx.finite(clock?.slackSeconds) ? clock.slackSeconds :
        ctx.finite(clock?.defenderLowerBound) ? clock.defenderLowerBound - view.time : null,
      slackBasis: "Own conditional objective slack, or time until public earliest defender securing; hidden progress unknown.",
      recovery: "Inspect the per-aperture diagnosis; consider closing with a clear preview, a surviving off-axis probe, or testing with own jam suspended. Never automatic.",
      comparison: "Three consecutive installed sensor-only edits; ≤10km site-relative motion and ≤0.2rad bearing change. Original range epochs only; same-epoch polls do not count." };
  }
function incomingBeams(events, limit = 3) {
    const rows = events.filter(e => e.type === "combat-light-received" && ctx.finite(e.incidenceBearing))
      .sort((a, b) => (a.at ?? a.time) - (b.at ?? b.time));
    if (!rows.length) return null;
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), clusters = [];
    for (const e of rows) {
      const gate = 3 * Math.max(e.incidenceBearingSigma || 0, .01);
      let cluster = clusters.find(c => Math.abs(wrap(e.incidenceBearing - Math.atan2(c.sy, c.sx))) <= gate);
      if (!cluster) clusters.push(cluster = { sx: 0, sy: 0, rows: [] });
      cluster.sx += Math.cos(e.incidenceBearing); cluster.sy += Math.sin(e.incidenceBearing); cluster.rows.push(e);
    }
    const groups = clusters.map(c => {
      const bearing = Math.atan2(c.sy, c.sx), last = c.rows.at(-1);
      return { bearing, spread: Math.max(...c.rows.map(e => Math.abs(wrap(e.incidenceBearing - bearing)))),
        bearingSigma: last.incidenceBearingSigma ?? null, receipts: c.rows.length,
        firstAt: c.rows[0].at ?? c.rows[0].time, lastAt: last.at ?? last.time,
 };
    }).sort((a, b) => b.lastAt - a.lastAt);
    return { receipts: rows.length, groups: groups.slice(0, limit), omittedGroups: Math.max(0, groups.length - limit),
      meaning: "World-frame direction (radians, atan2 y/x) from own hull toward where received directed-energy light came from, with measurement sigma. Directed energy did reach own hardware from about this bearing. Unauthenticated incoming-beam bearing: no range, emitter identity or affiliation; not a fire solution. Each receipt is also fused into own bearing-only contacts (source incident-beam)." };
  }
function ownIncoming(ship, events, start, limit = 3) {
    const retained = ship?.incomingBeams;
    if (!retained?.groups) return incomingBeams(events, limit);
    const groups = retained.groups.filter(g => !ctx.finite(start) || g.lastAt >= start);
    if (!groups.length) return incomingBeams(events, limit);
    return { receipts: groups.reduce((n, g) => n + g.receipts, 0), groups: groups.slice(0, limit),
      omittedGroups: Math.max(0, groups.length - limit) + (retained.omittedGroups || 0),
      meaning: "World-frame direction (radians, atan2 y/x) from own hull toward where received directed-energy light came from, with measurement sigma, from this hull's retained own receipts (last 120 s); directed energy did reach own hardware. Unauthenticated: no range, emitter identity or affiliation; not a fire solution." };
  }
function ownDamageSummary(view) {
    const report = view.source.turnReport, start = report?.startTime;
    const records = ctx.eventRecords(view).map(r => r.event).filter(e =>
      (!ctx.finite(start) || (e.at ?? e.time) >= start) && (e.at ?? e.time) <= view.time &&
      /^(combat-damage|combat-module-destroyed|combat-kill|combat-light-received|combat-surface-absorbed|surface-impact|drive-burnout)$/.test(e.type));
    const losses = (report?.hardwareLoss || []).filter(l => view.own.some(s =>
      s.id === l.shipIdAtStart || s.inventory?.some(m => m.id === l.moduleId)));
    const dead = ship => ship.alive === false || ship.inventory?.length > 0 && ship.inventory.every(m => m.hp <= 0);
    const rows = view.own.flatMap(ship => {
      const modules = losses.filter(l => l.shipIdAtStart === ship.id);
      const events = records.filter(e => e.shipId === ship.id || e.ownBodyId === ship.id);
      if (!modules.length && !events.some(e => !["combat-surface-absorbed", "combat-light-received"].includes(e.type))) return [];
      const times = events.map(e => e.at ?? e.time).filter(ctx.finite);
      const firstAt = times.length ? Math.min(...times) : null, lastAt = times.length ? Math.max(...times) : null;
      const passive = times.length ? view.contacts.filter(c =>
        (c.receiverId ?? c.estimateReceiverId ?? c.origin?.observerId) === ship.id &&
        ctx.finite(c.receivedAt) && c.receivedAt >= firstAt - 1 && c.receivedAt <= lastAt &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time).sort((a, b) => b.receivedAt - a.receivedAt) : [];
      const destroyed = dead(ship), identified = events.some(e => ["combat-surface-absorbed", "surface-impact", "drive-burnout"].includes(e.type));
      const light = events.some(e => e.type === "combat-light-received");
      const incoming = ownIncoming(ship, events, start);
      const causes = [...new Set(events.filter(e => ["combat-kill", "combat-damage", "combat-module-destroyed"].includes(e.type) &&
        ["blast", "laser", "surface", "drive-burnout"].includes(e.cause)).map(e => e.cause))];
      return [{ shipId: ship.id, status: destroyed ? ship.alive === false ? "destroyed" : "all-hardware-destroyed" : "damaged",
        hpLost: modules.length ? modules.reduce((n, m) => n + (m.hpLost || 0), 0) : null,
        modulesDestroyed: modules.filter(m => m.before > 0 && m.after <= 0).length,
        modules: modules.slice(0, 4).map(m => ctx.pick(m, ["moduleId", "before", "after", "hpLost"])),
        omittedModules: Math.max(0, modules.length - 4),
        firstAt, lastAt,
        causes, causeBasis: causes.length ? "delivered-own-incident-receipts" : "unknown",
        source: causes.length ? `Delivered own ${causes.join("/")} loss receipt; opposing weapon identity and range are unknown.` :
          identified ? `Delivered own ${events.some(e => /surface/.test(e.type)) ? "surface impact/absorption" : "drive burnout"} receipt; inspect exact incident records.` :
          incoming ? "Own hardware received directed energy; see incomingBeams for its arrival bearing. Source range, identity and affiliation are unknown." :
          light ? "Own hardware received directed energy; source/affiliation unknown; receipt has no measured bearing." :
          `${destroyed ? "Destroyed" : "Damaged"}; no delivered evidence identifies the source.`,
        ...(incoming ? { incomingBeams: incoming } : {}),
        evidence: events.slice(-2).map(e => ctx.pick(e, ["type", "at", "time", "cause", "moduleId", "moduleType", "energy", "phenomenon", "bearing", "heading", "incidenceBearing", "incidenceBearingSigma"])),
        omittedEvidence: Math.max(0, events.length - 2),
        passiveEvidence: { hypotheses: passive.length, rows: passive.slice(0, 1).map(c => ({
          contactId: c.id, ...ctx.pick(c, ["kind", "layer", "bearing", "bearingSigma", "receivedAt", "deliveredAt"]),
          observedAt: ctx.measurementEpoch(c) ?? null, inspect: { kind: "contact", id: c.id, facet: "full" } })),
          omitted: Math.max(0, passive.length - 1),
          meaning: "Retained receiver-local hypotheses received within one second before first damage through the last incident; unassociated with damage, not authenticated weapon/source evidence. No retained match does not establish no light." },
        inspect: { kind: "events", facet: "full", shipId: ship.id, ...(ctx.finite(start) ? { since: start } : {}), snapshotId: ctx.snapshot(view) } }];
    }).sort((a, b) => Number(b.status !== "damaged") - Number(a.status !== "damaged") || (a.firstAt ?? Infinity) - (b.firstAt ?? Infinity));
    const carriedHistory = view.own.filter(s => s.captain?.damage?.carriedHistory?.rows.length).slice(0, 4)
      .map(s => ({ shipId: s.id, ...s.captain.damage.carriedHistory }));
    return { window: report ? [report.startTime, report.endTime] : null,
      ...(carriedHistory.length ? { carriedHistory } : {}),
      affectedShips: rows.length, hpLost: report?.hardwareLoss ? losses.reduce((n, m) => n + (m.hpLost || 0), 0) : null,
      modulesDestroyed: losses.filter(m => m.before > 0 && m.after <= 0).length,
      destroyedShips: rows.filter(r => r.status !== "damaged").map(r => r.shipId),
      totalDestroyedShips: view.own.filter(dead).length,
      ships: rows.slice(0, 6), omittedShips: Math.max(0, rows.length - 6),
      basis: "Own hardware and delivered incident records, including non-combat costs. Unassociated light is not source identification.",
      inspect: { kind: "events", facet: "groups", ...(ctx.finite(start) ? { since: start } : {}), snapshotId: ctx.snapshot(view) } };
  }
function lossesSinceBoundary(view, damage = ownDamageSummary(view)) {
    if (!damage.window) return null;
    const lost = damage.destroyedShips, damaged = damage.ships.filter(r => r.status === "damaged" && r.hpLost > 0).map(r => r.shipId);
    if (!(damage.modulesDestroyed || lost.length || damaged.length || damage.hpLost > 0)) return null;
    const remaining = view.own.filter(s => s.alive !== false && s.inventory?.some(m => m.hp > 0)).length;
    // Compact: it leads every planning brief; the brief states once that standing orders do not adapt to losses.
    return { window: damage.window, ...(lost.length ? { hullsLost: lost.slice(0, 8) } : {}), ...(lost.length > 8 ? { omittedHullsLost: lost.length - 8 } : {}),
      ...(damaged.length ? { hullsDamaged: damaged.slice(0, 8) } : {}), ...(damage.omittedShips ? { omittedDamageRows: damage.omittedShips } : {}),
      modulesDestroyed: damage.modulesDestroyed, hpLost: damage.hpLost, hullsRemaining: remaining,
      ...(damage.ships.some(r => r.causes.length) ? { lossCauses: damage.ships.filter(r => r.causes.length)
        .slice(0, 6).map(r => ({ shipId: r.shipId, causes: r.causes, basis: r.causeBasis })) } : {}) };
  }
const earlyWindowFields = ["shortenedByOpponentRequest", "stoppedForOpponentDecision", "noOwnTriggeredInterrupt", "note"];
const fixedCadenceFields = ["syncGridSeconds", "nextSyncAt", "midWindowWakesRemaining", "maxMidWindowWakes", "incrementApplied", "nextIncrementAt"];
const fixedWakeFields = ["wake", "wakeAt", "originalEventAt", ...fixedCadenceFields];
function fixedCadence(view) {
    const { commandLimits: limits, planningClock: clock, phase } = view.source;
    if (!limits?.syncGridSeconds) return null;
    const nextSyncAt = limits.nextSyncAt ?? (Math.floor(view.time / limits.syncGridSeconds + 1e-9) + 1) * limits.syncGridSeconds;
    return { ...ctx.pick(limits, ["syncGridSeconds", "midWindowWakesRemaining", "maxMidWindowWakes"]), nextSyncAt,
      ...(phase === "planning" && ctx.finite(clock?.incrementSeconds) ?
        { ...ctx.pick(clock, ["incrementApplied"]), nextIncrementAt: nextSyncAt } : {}) };
}
function rolloutExplanation(view) {
    const rollout = view.source.rollout || view.source.turnReport?.rollout;
    if (!rollout) return null;
    const wake = ["sync-grid", "mid-window-wake", "brief-flyby"].includes(rollout.stopReason) ? rollout.stopReason : null;
    const grid = fixedCadence(view), ownGrid = !!grid;
    const wakeAt = rollout.endTime ?? view.source.turnReport?.endTime ?? view.time;
    let originalEventAt;
    if (wake === "mid-window-wake") {
      if (ctx.finite(rollout.originalEventAt)) originalEventAt = rollout.originalEventAt;
      else
        for (const rows of [rollout.causes, rollout.deferred]) for (const c of rows || []) {
          if (c.side && c.side !== view.source.side) continue;
          const at = c.originalEventAt ?? c.snappedFrom ?? c.at;
          if (ctx.finite(at) && at <= wakeAt && at < (originalEventAt ?? Infinity)) originalEventAt = at;
        }
    }
    const shortenedByAgreement = ownGrid ? false : ctx.finite(rollout.requestedDuration) && ctx.finite(rollout.agreedDuration) ?
      rollout.requestedDuration - rollout.agreedDuration > 1e-8 : !!rollout.shortenedByAgreement;
    const continuationStopped = view.source.decisionCadence === "fixed-planning" && (!ownGrid || rollout.authorizedWindows > 1) && view.source.phase !== "complete" &&
      ctx.finite(rollout.actualDuration) && ctx.finite(rollout.agreedDuration) && rollout.actualDuration < rollout.agreedDuration - 1e-8;
    const early = shortenedByAgreement || ctx.finite(rollout.requestedDuration) && ctx.finite(rollout.actualDuration) &&
      rollout.requestedDuration - rollout.actualDuration > 1e-8;
    const reasons = [rollout.stopReason, ...(rollout.causes || []).map(c => c.reason)].filter(Boolean);
    const stoppedForOpponentDecision = reasons.includes("other-side-decision");
    const shortenedByOpponentRequest = shortenedByAgreement || reasons.includes("opponent-shortened");
    const stoppedBeforeAgreement = ctx.finite(rollout.agreedDuration) && ctx.finite(rollout.actualDuration) &&
      rollout.agreedDuration - rollout.actualDuration > 1e-8;
    const noOwnTriggeredInterrupt = !ownGrid && early && view.source.phase !== "complete" && !rollout.ownInterrupts?.length &&
      reasons.every(r => ["agreed-window", "other-side-decision", "opponent-shortened"].includes(r));
    const note = noOwnTriggeredInterrupt ? stoppedForOpponentDecision ?
      "The opponent reached a decision point. No own-side evidence triggered the stop, and no own order error was reported." :
      shortenedByOpponentRequest && !stoppedBeforeAgreement ?
        "The opponent's shorter sealed request set the agreed horizon. No own-side evidence or order error triggered the early boundary." :
        "The shared window ended before your request. No own-side evidence triggered the stop, and no own order error was reported." : null;
    return { ...ctx.pick(rollout, ["requestedDuration", "agreedDuration", "actualDuration", "interrupted", "minimumCommanderWindow"]),
      interruptPolicy: view.source.commandLimits?.interruptPolicy ?? null, shortenedByAgreement,
      ...(ownGrid ? { ...grid, ...(wake ? { wake, wakeAt } : {}),
        ...(ctx.finite(originalEventAt) ? { originalEventAt } : {}) } : {}),
      ...(noOwnTriggeredInterrupt ? { noOwnTriggeredInterrupt, note,
        ...(shortenedByOpponentRequest ? { shortenedByOpponentRequest } : {}),
        ...(stoppedForOpponentDecision ? { stoppedForOpponentDecision: true } : {}) } : {}),
      ...(rollout.deferred?.length ? { deferred: rollout.deferred.slice(0, 8),
        omittedDeferred: Math.max(0, rollout.deferred.length - 8) } : {}),
      ...(continuationStopped ? { continuationStopped: true } : {}),
      meaning: wake === "mid-window-wake" ? "Own delivered evidence triggered your next 60-second planning tick." :
        wake === "brief-flyby" ? "Your requested brief-flyby planning tick arrived." :
        wake === "sync-grid" ? `Your planning decision resumed on the shared ${grid?.syncGridSeconds ?? 600}-second grid.` :
        noOwnTriggeredInterrupt && (rollout.interrupted || continuationStopped) ? `${note} This is not a transport failure.` :
        rollout.interrupted ? "Execution stopped early at a planning boundary for the listed delivered decision reasons; not a transport failure." :
        continuationStopped ? "Quiet continuation ended at a planning boundary for the listed decision reasons; the full agreed horizon did not execute." :
        shortenedByAgreement ?
          "The shorter sealed request set the agreed window; it completed normally, not a gameplay interrupt." :
          "The agreed execution window completed normally.",
      recovery: "Read this snapshot's actual elapsed time and own incident report before the next decision; do not resend accepted orders.",
      causes: (rollout.causes || []).slice(0, 8).map(cause => {
        const message = {
          "reachable-contact": { message: "Delivered contact entered the reachable encounter envelope; not confirmation of current weapon range or enemy fire." },
          "survey-evidence": { message: "Delivered survey changed a candidate interpretation. This alone does not revoke a public starting site's qualification; check own capture state." },
          "own-material-damage": { message: `${cause.cause ? `Own ${cause.cause} loss` : "Material own damage"} reported; read notices.ownDamage, remaining capability and standing orders before resealing.` },
          "own-shield-depleting": { message: "Own shield reserve nearly depleted under sustained incoming energy while propulsion remains; read combat.shields (charge trend, facing, incoming rate/bearings) and decide whether to withdraw, re-face or accept. Advisory, not an order." },
          "own-physical-change": { message: `${cause.cause ? `Own ${cause.cause} loss reported` : "Own physical damage or hardware loss reported"}; read notices.ownDamage and exact incident pages. Opposing source identity may be unknown.` },
        }[cause.reason]?.message ?? cause.message;
        const when = ctx.eventTimeLabel(view, cause.originalEventAt ?? cause.snappedFrom ?? cause.at ?? cause.time);
        return { ...cause, ...(message ? { message: when ? `${when}: ${message}` : message } : {}) };
      }), omittedCauses: Math.max(0, (rollout.causes?.length || 0) - 8) };
  }
function combatSummary(view) {
    const report = view.source.turnReport, counts = report?.counts;
    const owned = new Set(view.own.map(s => s.id)), records = ctx.eventRecords(view).filter(r =>
      (!ctx.finite(report?.startTime) || (r.event.at ?? r.event.time) >= report.startTime) &&
      (!r.event.side || r.event.side === view.source.side));
    const ownEvents = records.filter(r => owned.has(r.event.shipId));
    const withheld = [...new Set(ownEvents.filter(r => r.event.type === "combat-fire-withheld").map(r => r.event.reason).filter(Boolean))];
    const damage = ownDamageSummary(view);
    const reports = view.own.map(s => s.fireControl || report?.ships?.[s.id]?.fireControl).filter(Boolean);
    const hulls = ownCombatHulls(view, report);
    const allWithheld = {};
    for (const r of reports) for (const t of r.targets || []) for (const [reason, count] of Object.entries(t.withheld || {}))
      allWithheld[reason] = (allWithheld[reason] || 0) + count;
    const picture = view.scope === "commander" ? ctx.fleetPicture(view).counts : null;
    const shields = shieldSummary(view);
    const windowSummary = ctx.rejectionSummary(allWithheld, 1);
    const blockerRank = h => ctx.lineOfFireReasons.has(h.current.reason) ? 3 : h.current.reason === "pulse-reach" ? 2 :
      ctx.trackEvidenceReasons.has(h.current.reason) || ["no-fresh-ranged-track", "bearing-only-no-range"].includes(h.current.reason) ? 0 : 1;
    const currentBlocked = hulls.filter(h => h.current?.status === "blocked" && h.current.reason)
      .sort((a, b) => blockerRank(b) - blockerRank(a) || a.shipId.localeCompare(b.shipId));
    const hullRecovery = h => h.current?.reason ? h.recovery ?? null : null;
    const fleetPulses = counts?.["combat-fire"] ?? hulls.reduce((n, h) => n + h.pulses, 0);
    // While own lasers fired, evidence rejections were other unranged/stale hypotheses, not the fired tracks' blocker.
    const evidenceWhileFiring = fleetPulses > 0 && windowSummary.top[0]?.reason === "insufficient-track-evidence";
    const engagement = ctx.engagementSummary(view);
    const fireHeadline = ctx.ownFireHeadlines(view);
    return { ...(fireHeadline ? { ownFire: fireHeadline } : {}), window: report ? [report.startTime, report.endTime] : null,
      ...(engagement ? { engagement } : {}),
      hulls: hulls.slice(0, 8), omittedHulls: Math.max(0, hulls.length - 8),
      ...(shields.hulls.length ? { shields } : {}),
      hullColumns: "fired [localId,pulses]: emissions, not hits." +
        (hulls.some(h => h.spent) ? " spent [pulses,sinceT]: own pulses since first fire; effectEvidence: delivered evidence only (none is normal; no hit receipts)." : "") +
        (hulls.some(h => h.fixedArc) ? " fixedArc [heading,width]: auto fire at ranged tracks inside the arc only, never area fire along a bearing." : "") +
        " targetsEligible: any retained aim passed this window (null: unknown). current: forecast now. window*: historical rejected evaluations. damage [hpLost,modulesDestroyed,shieldAbsorptions,directedEnergyReceipts]. Exact clocks/rejections: hullDetails.",
      ...(reports.length || hulls.length ? { fireStatus: { pulsesEmitted: counts?.["combat-fire"] ?? hulls.reduce((n, h) => n + h.pulses, 0),
        firing: hulls.filter(h => h.pulses > 0).length,
        fired: hulls.filter(h => h.pulses > 0).slice(0, 4).map(h => ({ shipId: h.shipId, pulses: h.pulses,
          targets: h.fired, otherTargetPulses: Math.max(0, h.pulses - h.fired.reduce((n, t) => n + t[1], 0)) })),
        omittedFiringHulls: Math.max(0, hulls.filter(h => h.pulses > 0).length - 4),
        noEligibleTarget: hulls.filter(h => h.targetsEligible === false).map(h => h.shipId).slice(0, 8),
        window: report ? [report.startTime, report.endTime] : null,
        ...(hulls.some(h => h.targetsEligible === false) ? {
          noEligibleTargetScope: "No retained eligible aims or pulses in window; not current eligibility or a hull count." } : {}),
        ...(ctx.finite(report?.startTime) && ctx.finite(report?.endTime) && report.endTime > report.startTime && (counts?.["combat-fire"] ?? hulls.reduce((n, h) => n + h.pulses, 0)) > 0 ? {
          pulsesPerMinute: +((counts?.["combat-fire"] ?? hulls.reduce((n, h) => n + h.pulses, 0)) * 60 / (report.endTime - report.startTime)).toFixed(1) } : {}),
        ...(currentBlocked.length ? { currentBlockers: currentBlocked.slice(0, 4).map(h => [h.shipId, h.current.reason, h.current.blocker]),
          ...(currentBlocked.length > 4 ? { omittedCurrentBlockers: currentBlocked.length - 4 } : {}) } : {}),
        ...(windowSummary.total ? { windowRejection: windowSummary.top[0]?.reason ?? null } : {}),
        ...(evidenceWhileFiring ? { windowRejectionScope: ctx.evidenceWhileFiringScope } : {}),
        ...(currentBlocked[0] && hullRecovery(currentBlocked[0]) ? { recovery: hullRecovery(currentBlocked[0]) } :
          !evidenceWhileFiring && ctx.fireRemedies[windowSummary.top[0]?.reason] ? { recovery: ctx.fireRemedies[windowSummary.top[0].reason] } : {}),
        ...(hulls.some(h => h.pulses > 0) || counts?.["combat-fire"] > 0 ? { hitConfirmation: "Not delivered: no hit/damage receipt; light is ordinary evidence. Judge effect from later delivered tracks." } : {}) } } : {}),
      ...(hulls.some(h => h.targetEffects) ? { targetEffectMeaning: ctx.targetEffectMeaning,
        targetEffectColumns: ["contactId", "ownPulsesEmitted", "shieldInterceptionTransients", "hullDamageEvidence", "latestShieldState", "ageSeconds", "observedInWindow"],
        ...(ctx.shieldCounterNote(view) ? { shieldCounterNote: ctx.shieldCounterNote(view) } : {}) } : {}),
      hullDetails: { kind: "ship", facet: "fire-control" }, enemyHitReceipts: "unavailable-by-design",
      ...(picture ? { enemyEvidenceGroups: { current: picture.current, aging: picture.aging, stale: picture.stale, unknown: picture.unknown,
        total: picture.fleetReports, receiverHypotheses: picture.receiverHypotheses, distinctHullEstimate: "unavailable",
        meaning: ctx.groupedEvidenceMeaning } } :
        { contactHypotheses: { count: view.contacts.length, meaning: "Receiver-local hypotheses, not enemy ships." } }),
      ownPulsesEmitted: counts ? counts["combat-fire"] ?? hulls.reduce((n, h) => n + h.pulses, 0) : reports.length ? hulls.reduce((n, h) => n + h.pulses, 0) : null,
      withheldEvents: counts ? counts["combat-fire-withheld"] ?? 0 : null, withheldReasons: withheld.slice(0, 3),
      ...(withheld.length > 3 ? { omittedWithheldReasons: withheld.length - 3 } : {}),
      withheldReasonsCoverage: "Retained delivered events only; counters can exceed these records.",
      receivedEnemyLight: null,
      receivedDirectedEnergyEvents: counts ? counts["combat-light-received"] ??
        (report.lightReceiptCoverage === "hardware-interception-v1" ? 0 : null) : null,
      receivedLightMeaning: "Enemy attribution is unknown, not zero received light. receivedDirectedEnergyEvents counts own hardware interceptions before shields, not sensor detections or identified enemy shots; null means unavailable. Passive returns can include unclassified weapon light.",
      shieldAbsorptionEvents: counts ? counts["combat-shield"] ?? 0 : null, shieldAbsorbedEnergy: null,
      ownHpLost: damage.hpLost, ownModulesDestroyed: damage.modulesDestroyed,
      ownDestroyedHulls: damage.destroyedShips,
      enemyDamageOrDestruction: "unknown",
      targetOutcome: "Pulses are own emission receipts and hit probabilities are forecasts; missing/stale contact support is not a hit or kill confirmation. Hit confirmation is unavailable by design (rules.combat).",
      basis: "Own authenticated receipts and hardware changes (including non-combat costs); emission is not a hit. Missing enemy contacts are not kills.",
      inspect: { kind: "events", facet: "groups", snapshotId: ctx.snapshot(view) } };
  }
function shieldSummary(view, limit = 6) {
    const report = view.source.turnReport, start = report?.startTime, atStart = report?.shieldAtStart || {};
    const span = ctx.finite(start) && view.time > start ? view.time - start : null, round = (n, d = 1) => ctx.finite(n) ? +n.toFixed(d) : null;
    const records = ctx.eventRecords(view).map(r => r.event).filter(e => !ctx.finite(start) || (e.at ?? e.time) >= start);
    const facing = s => s.enabled === false ? "disabled" : s.mode === "track" ? `track ${s.targetId ?? "auto"}` :
      !ctx.finite(s.width) || s.width >= 2 * Math.PI - 1e-6 ? "all-round" :
      ctx.finite(s.heading) ? `fixed ${s.heading.toFixed(2)}±${(s.width / 2).toFixed(2)}` : "fixed heading-unknown";
    const rows = view.own.filter(ship => ship.alive !== false).flatMap(ship => {
      const shields = (ship.inventory || []).filter(m => m.type === "shield" && m.hp > 0);
      if (!shields.length) return [];
      const per = view.rules?.shieldCapacity, capacity = ctx.finite(per) ? per * shields.length : null;
      const charge = shields.every(m => ctx.finite(m.shieldCharge)) ? shields.reduce((n, m) => n + m.shieldCharge, 0) : null;
      const fraction = ctx.finite(charge) && capacity > 0 ? charge / capacity : null;
      const n = report?.ships?.[ship.id]?.counts || {}, before = atStart[ship.id];
      const events = records.filter(e => e.shipId === ship.id || e.ownBodyId === ship.id), incoming = ownIncoming(ship, events, start, 2);
      const hpLost = (report?.hardwareLoss || []).filter(l => l.shipIdAtStart === ship.id || ship.inventory.some(m => m.id === l.moduleId))
        .reduce((sum, l) => sum + (l.hpLost || 0), 0);
      const receipts = n["combat-light-received"] ?? 0, absorptions = n["combat-shield"] ?? 0;
      const groups = new Map();
      for (const m of shields) {
        const settings = { ...ship.systems?.shield, ...m.mission };
        const override = !!m.mission && ["enabled", "mode", "heading", "width", "targetId", "strategy"]
          .some(k => m.mission[k] !== undefined && JSON.stringify(m.mission[k]) !== JSON.stringify(ship.systems?.shield?.[k]));
        const key = `${facing(settings)}|${settings.strategy ?? "steady"}|${override ? "module-override" : "hull"}`;
        if (!groups.has(key)) groups.set(key, [...key.split("|"), 0]);
        groups.get(key)[3]++;
      }
      const drives = ship.inventory.filter(m => m.type === "drive" && m.hp > 0).length;
      const cooldown = m => ctx.shieldRechargeClock(view, m);
      const depleting = fraction !== null && fraction <= .25 && (receipts || absorptions || hpLost) > 0;
      const lowest = shields.length > 1 && shields.every(m => ctx.finite(m.shieldCharge)) && ctx.finite(per) ?
        shields.reduce((a, b) => b.shieldCharge < a.shieldCharge ? b : a) : null;
      return [{ shipId: ship.id, charge: [round(charge), capacity], fraction: round(fraction, 2),
        trend: ctx.finite(before) && ctx.finite(charge) ? [round(charge - before), span ? round((charge - before) / span * 60) : null] : null,
        facing: [...groups.values()].slice(0, 2), ...(groups.size > 2 ? { otherFacings: groups.size - 2 } : {}),
        incoming: [absorptions, receipts, round(hpLost), span ? round(receipts / span * 60) : null],
        ...(incoming ? { bearings: incoming.groups.map(g => [round(g.bearing, 2), g.receipts, round(g.lastAt)]) } : {}),
        ...(lowest ? { lowest: [lowest.id, round(lowest.shieldCharge / (lowest.shieldCapacity ?? per), 2)] } : {}),
        modules: [...shields].sort((a, b) => (a.shieldCharge ?? Infinity) - (b.shieldCharge ?? Infinity)).slice(0, 4)
          .map(m => { const clock = cooldown(m); return [m.id, round(m.shieldCharge), round(clock.remaining), round(clock.resumesAt)]; }),
        ...(shields.length > 4 ? { otherModules: shields.length - 4 } : {}), drives,
        ...(depleting ? { attention: drives ? "reserve-low-under-fire; propulsion available" : "reserve-low-under-fire; no operational drive" } : {}) }];
    }).sort((a, b) => (a.fraction ?? 2) - (b.fraction ?? 2) || a.shipId.localeCompare(b.shipId));
    return { window: report ? [report.startTime, report.endTime] : null, hulls: rows.slice(0, limit), omittedHulls: Math.max(0, rows.length - limit),
      moduleColumns: ["id", "charge", "cooldownSeconds", "rechargeResumesAt"],
      recharge: { noHitSeconds: view.rules?.shieldCooldown ?? null, perSecond: view.rules?.shieldRecharge ?? null,
        clock: "module-last-absorbed-hit" },
      columns: "charge [now, live capacity]; trend [delta since window start, per minute]; facing [facing rad, strategy, source, modules]; incoming [shield absorptions, directed-energy receipts, hpLost, receipts per minute]; bearings [incident bearing rad, receipts, lastAt]; lowest [most depleted bank id, fraction]; modules [id, charge, cooldown s, recharge resumesAt t] (most depleted first)",
      meaning: "Own shield telemetry and own receipts this window. Independent module charges, not a pooled bank; bearings are unauthenticated arrival directions, not fire solutions.",
      inspect: { kind: "ship", facet: "resources" } };
  }
function ownCombatHulls(view, report) {
    return view.own.flatMap(ship => {
      const own = report?.ships?.[ship.id], n = own?.counts || {}, rows = (ship.fireControl || own?.fireControl)?.targets || [];
      const withheld = {};
      for (const row of rows) for (const [reason, count] of Object.entries(row.withheld || {}))
        if (count) withheld[reason] = (withheld[reason] || 0) + count;
      const losses = (report?.hardwareLoss || []).filter(l => l.shipIdAtStart === ship.id || ship.inventory?.some(m => m.id === l.moduleId));
      const pulses = n["combat-fire"] ?? (ship.fireControl || own?.fireControl)?.pulsesEmitted ??
        rows.reduce((sum, row) => sum + (row.pulsesEmitted || 0), 0);
      const damage = [losses.reduce((sum, l) => sum + (l.hpLost || 0), 0), losses.filter(l => l.before > 0 && l.after <= 0).length,
        n["combat-shield"] ?? 0, n["combat-light-received"] ?? 0];
      if (!pulses && !rows.length && !damage.some(Boolean) && !n["combat-damage"]) return [];
      const status = rows.length ? ctx.fireControl(view, ship, true) : null;
      const ledger = ctx.fireLedgerSummary(view, ship, 2), arcs = ctx.fixedArcs(ship);
      const fired = (status?.targets || []).filter(row => row.pulsesEmitted > 0).sort((a, b) => b.pulsesEmitted - a.pulsesEmitted);
      const shieldEffects = fired.filter(row => ctx.shieldSeenDuringFire(row.effects?.latestShield));
      const reasons = ctx.rejectionSummary(withheld, 3, rows);
      const occluders = [...new Set(rows.map(row => (row.occlusion?.blocker || row.friendlyObstruction?.blocker || row.blocker)?.id).filter(Boolean))];
      const friendly = rows.find(row => row.withheld?.["friendly-beam-obstruction"] && row.friendlyObstruction)?.friendlyObstruction;
      // Raw rejected-aim counts repeat per hypothesis per evaluation; the default row keeps only
      // whether anything was eligible and the dominant reason (exact counts: fire-control facet).
      const eligible = pulses > 0 || rows.some(row => row.eligible > 0 || row.pulsesEmitted > 0);
      const primary = reasons.top[0]?.reason;
      const occludedRow = primary === "target-occluded" ? rows.filter(row => row.withheld?.["target-occluded"] && (row.occlusion?.blocker || row.blocker))
        .sort((a, b) => b.withheld["target-occluded"] - a.withheld["target-occluded"])[0] : null;
      const occluder = occludedRow ? occludedRow.occlusion?.blocker || occludedRow.blocker : null;
      const occluderName = occluder ? view.bodies.find(b => b.id === occluder.id)?.name || occluder.id : null;
      const friendlyRelation = friendly?.relation || {};
      // A line-of-fire primary describes its actual blocker; the current forecast stays separately labelled.
      const ownOccluder = primary === "target-occluded" && occluder ? ctx.friendlyOccluder(view, ship, occluder, occludedRow.contactId) : null;
      const lineBlock = ownOccluder ? { summary: `own hull ${occluder.id} blocked line of sight to ${occludedRow.contactId}`, recovery: ownOccluder.recovery } :
        primary === "target-occluded" && occluder ? {
        summary: `${occluder.id}${occluderName !== occluder.id ? ` (${occluderName})` : ""} blocked line of sight to ${occludedRow.contactId}`,
        recovery: `Change geometry for a clear line of sight past ${occluder.id}; inspect the ship fire-control facet for a clear-sight recoveryForecast.` } :
        primary === "friendly-beam-obstruction" && friendly ? {
          summary: `own hull ${friendly.blocker.id} in the beam path to ${friendly.contactId ?? "the target"}` +
            (ctx.finite(friendlyRelation.clearanceKm) && ctx.finite(friendlyRelation.requiredClearanceKm) ?
              ` (clearance ${friendlyRelation.clearanceKm.toFixed(2)} km < required ${friendlyRelation.requiredClearanceKm.toFixed(2)} km)` : ""),
          recovery: friendly.recovery || "An own hull blocked this laser line; validate or preview to see FRIENDLY_BEAM_OBSTRUCTION with the blocker and a separation." } :
        primary === "own-active-shield" ? { summary: "own raised shield covered the firing bearing",
          recovery: "Link the shield with strategy:'sync-open', syncSystem:'laser' (lowered only for actual pulses), or re-face it." } : null;
      const current = ["eligible", "blocked"].includes(status?.current?.status) ? { status: status.current.status,
        ...(status.current.blocker ? { reason: status.current.blocker.reason, blocker: status.current.blocker.summary,
          ...(status.current.blocker.also ? { also: status.current.blocker.also } : {}) } : {}) } : null;
      const currentRecovery = current?.reason ? status.current.blocker.recovery ?? null : null;
      return [{ shipId: ship.id, pulses, targetsEligible: eligible ? true : rows.length ? false : null,
        ...(current ? { current } : {}),
        ...(primary ? { windowRejection: primary } : {}),
        ...(pulses > 0 && primary === "insufficient-track-evidence" ? { windowRejectionScope: ctx.evidenceWhileFiringScope } : {}),
        ...(lineBlock && lineBlock.summary !== current?.blocker ? { windowBlocker: lineBlock.summary } : {}),
        ...(reasons.top.length + reasons.omittedReasons > 1 ? { otherBlockReasons: reasons.top.length + reasons.omittedReasons - 1 } : {}),
        ...(withheld["own-active-shield"] ? { ownShieldBlocking: true } : {}),
        fired: fired.slice(0, 2).map(row => [row.contactId, row.pulsesEmitted]),
        ...(shieldEffects.length ? { targetEffects: shieldEffects.slice(0, 2).map(row => {
          const e = row.effects, s = e?.latestShield;
          return [row.contactId, row.pulsesEmitted, e?.shieldInterceptionTransients ?? null, e?.hullDamageEvidence ?? null,
            s?.state ?? "unavailable", s?.ageSeconds ?? null, s?.observedInWindow ?? null];
        }), ...(shieldEffects.length > 2 ? { omittedTargetEffects: shieldEffects.length - 2 } : {}) } : {}),
        ...(fired.length > 2 ? { otherFiredTargets: fired.length - 2 } : {}),
        ...(ledger ? { spent: [ledger.pulses, ledger.since], effectEvidence: ledger.targets.map(t => `${t[0]}: ${t[2]}`) } : {}),
        ...(arcs.length ? { fixedArc: arcs.map(a => [a.heading, a.width]) } : {}),
        ...(status?.aliases ? { aliases: status.aliases } : {}),
        ...(status?.flightTarget?.sameAsFired === false ? { flightTarget: status.flightTarget.contactId } : {}),
        ...(occluders.length ? { occluders: occluders.slice(0, 2) } : {}),
        ...(friendly ? { friendlyObstruction: { blockerId: friendly.blocker.id,
          ...ctx.pick(friendly.relation, ["at", "knowledgeEpoch", "clearanceKm", "requiredClearanceKm",
            "actualAngleRadians", "requiredAngleRadians", "suggestedSeparationKm"]), blockerFixAge: ctx.blockerFixAge(friendly) } } : {}),
        damage,
        ...(lineBlock && (!currentRecovery || current.reason === primary) ? { recovery: lineBlock.recovery } : currentRecovery ? { recovery: currentRecovery } :
          withheld["friendly-beam-obstruction"] ? { recovery: friendly?.recovery ||
          "An own hull blocked this laser line; validate or preview to see FRIENDLY_BEAM_OBSTRUCTION with the blocker and a separation." } :
          !pulses && withheld["pulse-reach"] ? { recovery: "Targets were beyond pulse reach; close range or retarget a nearer delivered track." } : {}) }];
    }).sort((a, b) => b.pulses - a.pulses || b.damage[0] - a.damage[0] || a.shipId.localeCompare(b.shipId));
  }
function decisionReview(view, command, issues = [], assessment = {}, strikeShipIds, draftId) {
    command ??= {};
    const coverage = deps.Commands.orderCoverage(view.own, command, view.time, strikeShipIds, view);
    const rescue = ctx.rescueReadiness(view, command);
    const terminals = view.own.filter(s => s.alive !== false).map(s => ctx.terminalReadiness(view, s, command)).filter(Boolean);
    if (command.reconfigure?.length) view = { ...view, own: deps.Commands.projectTopology(view.own, command) };
    const hulls = ctx.boardHulls(view);
    const payloads = payloadHypotheses(view);
    const review = { commitOccurred: false, decision: "whole-decision-atomic", coverage,
      rescueReadiness: rescue, terminalReadiness: terminals, captainCoverage: captainCoverage(view, command), warnings: deps.Commands.idleWarnings(coverage)
      .map(w => ({ ...w, correctiveCall: { ...w.correctiveCall, snapshotId: ctx.snapshot(view) } }))
      .concat(ctx.sectorObstruction(view), ctx.shieldFireWarnings(view, command), ctx.guidanceWarnings(view, command), ctx.reflexWarnings(view, command, undefined, { draftId }), ctx.defenceWarnings(view, command), ctx.jammingWarnings(view, command)),
      sealReview: sealReview(view, command, assessment.valid ?? (issues.length ? false : null), payloads, coverage),
      omittedHulls: "Unaddressed commandable hulls block sealing; explicitly continue, hold or order each hull.",
      ships: hulls.filter(row => {
        const ship = view.own.find(s => s.id === row.shipId);
        return ship?.alive !== false && (!ship?.inventory || ship.inventory.some(m => m.hp > 0));
      }).map(row => {
        const ship = view.own.find(s => s.id === row.shipId), patches = (command.groups || []).filter(g => g.shipIds.includes(ship.id));
        const topology = (command.reconfigure || []).filter(op => op.shipId === ship.id || op.targetId === ship.id);
        const fields = [...new Set([...patches.flatMap(g => Object.keys(g).filter(k => k !== "shipIds")), ...(topology.length ? ["topology"] : [])])], warnings = [], information = [];
        for (const warning of assessment.warnings || [])
          if (warning.dropsCaptureEligibility && warning.shipId === ship.id) warnings.push(warning);
        for (const diagnostic of deps.Commands.shieldScheduleDiagnostics(ship, patches.at(-1),
          patches.some(p => p.captain) ? stagedProgram(ship, patches) : null))
          (diagnostic.severity === "information" ? information : warnings).push(diagnostic);
        const terminal = terminals.find(r => r.shipId === ship.id), rescueRows = rescue.filter(r => r.shipId === ship.id);
        if (terminal?.reasons.length) warnings.push(ctx.terminalWarning(terminal));
        for (const row of rescueRows) if (row.current.status !== "ready") warnings.push({
          code: "RESCUE_COUPLING_REQUIRED", shipId: ship.id,
          message: `Rescue ${row.targetId}: ${row.current.status}; ${row.current.dwellSeconds ?? "unknown"}/${row.prerequisites.continuousSeconds}s coupling. Hardware moves only after coupling.`,
          recovery: row.recovery });
        const threats = payloads.filter(r => r.exposed.some(h => h.shipId === ship.id));
        if (threats.length) {
          const threat = threats[0], hit = threat.exposed.find(h => h.shipId === ship.id);
          warnings.push({ ...incomingPayloadWarning(threats), shipId: ship.id,
            contactId: threat.contactId, tcaSeconds: hit.tcaSeconds, missKm: hit.closestApproachKm,
            sigmaKm: hit.sigmaAtCPAKm,
            message: `${threat.contactId} by ${ship.id}: conditional CV miss ${hit.closestApproachKm}km in ${hit.tcaSeconds}s (age ${threat.evidenceAgeSeconds}s; sigma at pass ${hit.sigmaAtCPAKm ?? "unknown"}km). Arming unconfirmed.`,
            basis: "Standing CV geometry; drafted flight is not an evaluated escape." });
        }
        if (fields.includes("flight")) information.push({ code: "FLIGHT_PROGRAM_REPLACED", severity: "information", authored: true,
          message: "Flight change replaces the program and may restart capture clocks; omit flight to preserve them." });
        const proposedFlight = patches.findLast(p => p.flight)?.flight;
        const captureLeg = proposedFlight?.mode === "sequence" ? proposedFlight.legs.findIndex(l => l.mode === "capture") : -1;
        if (captureLeg > 0) warnings.push({ code: "CAPTURE_LEG_QUEUED", shipId: ship.id, captureLeg: captureLeg + 1,
          message: `Hull capture starts at leg ${captureLeg + 1}, after earlier timed/goal-gated legs; arming is not excavation.`,
          recovery: "To arm earlier without replacing flight, use moduleMissions:{captureModuleId:{mode:'capture',bodyId}}. It never steers; excavation still requires capture altitude/speed." });
        const installed = ship.captain?.program, draftedCaptain = patches.findLast(p => p.captain)?.captain;
        const dropped = (from, to) => (from || []).map(o => o.id).filter(id => !(to || []).some(o => o.id === id));
        const removed = draftedCaptain && installed ? { options: dropped(installed.watch?.options, draftedCaptain.watch?.options),
          wakeWhen: dropped(installed.watch?.wakeWhen, draftedCaptain.watch?.wakeWhen),
          responses: dropped(installed.responses, draftedCaptain.responses) } : null;
        if (removed && Object.values(removed).some(ids => ids.length)) warnings.push({ code: "CAPTAIN_STANDING_REMOVED", shipId: ship.id, removed,
          message: `${ship.id}: the drafted captain program removes installed ${Object.entries(removed).filter(([, ids]) => ids.length)
            .map(([field, ids]) => `${field} ${ids.join(", ")}`).join("; ")}.`,
          recovery: "draft_edit patch.captain without watch keeps the installed watch; repeat responses/options/wakeWhen you want to keep. Seal unchanged only if removal is intended." });
        const intents = ctx.laserIntents(ship, command).filter(i => i.enabled !== false);
        warnings.push(...ctx.fireEvidenceWarnings(view, command, [ship]), ...ctx.fixedArcWarnings(view, command, [ship]),
          ...ctx.combatEffectivenessWarnings(view, ship, command));
        const coverage = ctx.shieldCoverage({ ...view, own: [ship] }, command)[0];
        const timeline = ctx.shieldTimeline({ ...view, own: [ship] }, command)[0];
        if (timeline) warnings.push(...ctx.shieldTimelineWarnings([timeline]));
        let fireAssessment;
        const assessedFireGates = assessment.fireGates?.find(g => g.shipId === ship.id);
        const fireGates = assessedFireGates || ctx.fireGateView(view, ship, command);
        if (fireGates?.unlisted?.allListedIneligible) warnings.push({ code: "LASER_LIST_EXCLUDES_ELIGIBLE", shipId: ship.id, at: view.time,
          message: `Every listed laser target is ineligible; unlisted delivered tracks ${fireGates.unlisted.eligible.map(r => r.localId).join(", ")} qualify now.`,
          recovery: "Apply correctiveCall to append them, or set laser mode:'auto'. Conditional forecast, not a shot.",
          correctiveCall: { ...fireGates.unlisted.correctiveCall, arguments: { ...(view.source ? { snapshotId: ctx.snapshot(view) } : {}), ...fireGates.unlisted.correctiveCall.arguments } } });
        const stationCapture = ctx.stationCaptureStatus(view, ship);
        if (intents.length) {
          warnings.push(...ctx.shieldFireWarnings({ ...view, own: [ship] }, command), ...ctx.shieldCoverageWarnings(coverage ? [coverage] : []));
          const listed = intents.filter(i => i.mode === "track").flatMap(intent =>
            (intent.targetIds || [intent.targetId]).filter(Boolean).map(id =>
              ctx.engagementForecast(view, ship, intent, ctx.canonicalContact(view, id, ship.id))));
          const contacts = intents.some(i => i.mode !== "track") ? ctx.engagementContacts(view, ship) : [];
          const automatic = intents.filter(i => i.mode !== "track").flatMap(intent =>
            contacts.map(contact => ctx.engagementForecast(view, ship, intent, contact)));
          const candidates = [...listed, ...automatic];
          const changedFlight = (topology.length > 0 || patches.some(p => p.flight)) &&
            candidates.some(c => !["unresolved", "unavailable"].includes(c.status));
          const changedGates = changedFlight || patches.some(p => p.systems?.shield ||
            p.resetModuleMissions?.some(type => ["laser", "shield"].includes(type)) ||
            Object.keys(p.systems?.laser || {}).some(k => !["targetId", "targetIds", "mode", "priority"].includes(k)) ||
            Object.keys(p.moduleMissions || {}).some(id => ship.inventory?.some(m => m.id === id && ["laser", "shield"].includes(m.type))));
          if (!changedGates && candidates.some(c => c.status === "eligible"))
            fireAssessment = { status: "eligible", at: view.time, settings: "unchanged-by-patch", scope: "current receiver-local forecast" };
          if (listed.length && (assessedFireGates || changedGates || !listed.some(c => c.status === "eligible")) ||
              !listed.length && changedGates && automatic.some(c => c.status === "eligible")) {
            const unknown = assessedFireGates ? assessedFireGates.omittedTargets > 0 || assessedFireGates.rows.some(r => r.status === "unavailable") :
              changedGates || listed.some(c => c.status === "unavailable");
            if (!assessedFireGates?.rows.some(r => r.status === "eligible") && (unknown || listed.length)) warnings.push({ code: unknown ? "FIRE_ELIGIBILITY_UNASSESSED" : "NO_ELIGIBLE_TARGET", shipId: ship.id,
              at: view.time, scope: "Current receiver-local conditional designation forecasts for this selection; not last-window pulses.",
              message: unknown ? "Current evidence cannot establish eligibility under the proposed settings." :
                "No selected receiver-local candidate has a current eligible conditional solution.",
              recovery: "Read fireGates here; inspect ship facet acquisition for aliases, original age, probability, reach and lane gates. preview_draft assesses approach geometry. Accepted intent does not guarantee fire." });
          }
        }
        if (assessedFireGates) fireAssessment = {
          status: fireGates.rows.some(r => r.status === "eligible") ? "eligible" : "blocked", at: view.time,
          settings: "proposed-boundary", scope: fireGates.basis };
        const effectiveOrders = deps.Commands.effectiveOrderTable(ship, { patch: ctx.defencePatch(ship, command),
          program: stagedProgram(ship, patches), time: view.time, staged: !!command.reconfigure?.length });
        warnings.push(...effectiveOrders.notices);
        return { shipId: ship.id, change: topology.length || patches.some(deps.Commands.hasOrder) ? "changed" :
          command.hold?.includes(ship.id) ? "held" : command.continue?.includes(ship.id) ? "continued" : "unaddressed", fields,
          effectiveOrders,
          flight: fields.includes("flight") ? "replaced" : "standing-clocks-preserved",
          ...(fireAssessment ? { fireControlAssessment: fireAssessment } : {}), defence: ctx.defenceSummary(view, ship, command),
          ...(fireGates ? { fireGates } : {}),
          ...(stationCapture ? { stationCapture } : {}),
          untouchedCoasting: !fields.length && row.status === "coasting", ...(row.cue ? { cue: row.cue } : {}),
          ...(topology.length ? { topology } : {}),
          ...(rescueRows.length ? { rescueReadiness: rescueRows } : {}),
          ...(terminal ? { terminalReadiness: terminal } : {}),
          ...(() => { const preview = deps.Commands.moduleOrderPreview(ship, patches.at(-1) || null, stagedProgram(ship, patches));
            for (const c of preview.ownership.conflicts || []) warnings.push({ code: "ORDER_OWNERSHIP_CONFLICT", shipId: ship.id, conflict: c.code,
              ...ctx.pick(c, ["responseIds", "system", "fields", "modules", "moduleIds", "omittedModuleIds", "inspect", "overriddenBy", "field", "values"]), message: `${ship.id}: ${c.message}`,
              recovery: "Inspect orders facet moduleOrders.ownership; change or remove the response, or clear the module overrides, if this is not intended." });
            return ["shield", "laser"].some(t => preview[t]?.overrides.length || preview[t]?.clearedAtBoundary) || preview.ownership.conflicts ? { moduleOrders: preview } : {}; })(),
          ...(coverage ? { shieldCoverage: ctx.pick(coverage, ["firingFraction",
            "shieldUpFraction", "fireCoveredFraction", "uncoveredFireSeconds", "uncoveredFireWindows", "firstUncoveredAt",
            "longestUncoveredSeconds", "emissionOpening", "facings", "omittedFacings"]) } : {}),
          ...(timeline ? { shieldTimeline: timeline } : {}),
          sensorCues: ctx.sensorCueDiagnostics(view, ship, command).slice(0, 6),
          blockers: issues.filter(i => i.shipId === ship.id), warnings, information };
      }), globalBlockers: issues.filter(i => !i.shipId || !hulls.some(h => h.shipId === i.shipId &&
        view.own.find(s => s.id === h.shipId)?.inventory?.some(m => m.hp > 0))),
      recovery: "Fix blockers in draft_edit, validate, preview if useful, then seal the exact draft." };
    review.warnings.push(...review.ships.flatMap(row => row.warnings.filter(w =>
      ["CAPTAIN_STANDING_REMOVED", "RANGING_NO_LIVE_SENSOR", "LASER_DESIGNATIONS_STALE", "SHIELD_BANKS_EMPTY",
        "FIRE_ELIGIBILITY_UNASSESSED", "NO_ELIGIBLE_TARGET", "WEAPON_RANGE_INADEQUATE", "EFFECTIVE_SETTING_SHADOWED",
        "CAPTAIN_RESPONSE_UNAVAILABLE"].includes(w.code))));
    review.plan = planSummary(view, command, review);
    return Object.assign({ plan: review.plan }, review);
  }
function isSurfaceImpact(code) { return code === "PREDICTED_SURFACE_IMPACT" || code === "EXPECTED_SURFACE_LOSS"; }
function flightLabel(flight) {
    if (!flight) return "coast (no order)";
    const target = f => f.bodyId || f.cargoId || f.shipId || f.contactId || f.until?.bodyId || f.until?.contactId || f.targetId || "";
    const label = f => `${f.mode}${target(f) ? ` ${target(f)}` : ""}${f.mode === "station" ?
      ` offset(${f.offset?.x},${f.offset?.y})km` : f.until ? ` ≤${f.until.range}km` : ""}${f.impactBodyId ? ` [allow impact: ${f.impactBodyId}]` : ""}`;
    if (flight.mode === "sequence") {
      const legs = flight.legs || [];
      return `sequence ${legs.slice(0, 4).map(label).join("→")}${legs.length > 4 ? `→+${legs.length - 4}` : ""}`;
    }
    return label(flight);
  }
function stagedProgram(ship, groups) {
    const group = groups.findLast(g => (!g.shipIds || g.shipIds.includes(ship.id)) && (g.captain || g.briefing !== undefined));
    return group ? deps.Commands.effectiveCaptainDirective(ship, group).program : ship.captain?.program;
  }
function draftedCaptain(ship, command, time) {
    const group = command?.groups?.findLast(g => g.shipIds?.includes(ship.id));
    return group && deps.Commands.effectiveCaptainDirective(ship, group, time);
  }
function captainTriggerReport(view, ship, limit = 3) {
    const start = view.source?.turnReport?.startTime;
    if (!ctx.finite(start)) return { since: null, rows: [], omitted: 0,
      coverage: "Latest turn window unavailable; retained history remains in captain-timeline." };
    const entries = (ship.captain?.trace || ship.captainTrace)?.entries || [];
    const rows = entries.filter(e => e.status === "skipped" && (!ctx.finite(start) || (e.lastAt ?? e.at) >= start))
      .flatMap(e => {
        const p = (e.latestInputs || e.inputs)?.predicate;
        if (!p?.nearMisses?.length) return [];
        return p.nearMisses.map(m => ({
          responseId: e.id, at: e.lastAt ?? e.at, ...ctx.pick(m, ["contactId", "condition", "actual", "threshold"]),
          reason: e.reason,
        }));
      }).reverse();
    return { since: start ?? null, rows: rows.slice(0, limit), omitted: Math.max(0, rows.length - limit),
      coverage: "Retained receiver-local evaluations, not all enemy activity; repeated conditions coalesce." };
  }
function pruneCaptainCall(view, shipId, context) {
    if (view.scope !== "commander" || view.source.phase !== "planning" || view.source.submitted || view.source.resolving) return;
    return context.pruneCaptainCorrection?.(ctx.snapshot(view), shipId);
  }
function effectiveCaptain(view, requested, command = {}, projected = deps.Commands.projectTopology(view.own, command), evaluate = true, context = {}) {
    let ship = projected.find(s => s.id === requested.id) || requested;
    const seen = new Set();
    while ((ship.mergedInto || ship.assemblyTargetId) && !seen.has(ship.id)) {
      seen.add(ship.id);
      ship = projected.find(s => s.id === (ship.mergedInto || ship.assemblyTargetId)) || ship;
    }
    const request = command.groups?.findLast(g => g.shipIds?.includes(ship.id));
    const { program, policyChanged, briefingStaged } = deps.Commands.effectiveCaptainDirective(ship, request, view.time);
    const source = policyChanged ? { kind: request.shipIds.length > 1 ? "group" : "hull", shipIds: request.shipIds } :
      ship.captain?.programOwner || { kind: program.orders === deps.CaptainOrders.defaultOrders ? "default" : "hull", shipIds: [ship.id] };
    const patch = ctx.defencePatch(ship, command), shadowed = [];
    for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
      const group = (patch.systems?.[m.type]?.groups || ship.systems?.[m.type]?.groups)?.find(g => g.moduleIds?.includes(m.id));
      for (const effect of deps.Commands.settingEffects(ship, m, patch)) {
        const owner = group && effect.owner.kind !== "rule" ? `group:${group.id}` : `${effect.owner.kind}${effect.owner.id ? ":" + effect.owner.id : ""}`;
        const writer = `${effect.owner.kind}${effect.owner.id ? ":" + effect.owner.id : ""}`;
        const key = `${m.type}.${effect.field}`;
        const row = shadowed.find(r => r.field === key && r.owner === owner && r.writer === writer &&
          JSON.stringify(r.effective) === JSON.stringify(effect.effective) && JSON.stringify(r.authored) === JSON.stringify(effect.authored));
        if (row) row.modules.push(m.id);
        else shadowed.push({ field: key, authored: effect.authored, effective: effect.effective, owner, writer, modules: [m.id],
          nextTrigger: (program.responses || []).filter(r => {
            const scope = deps.Commands.responseScope(r, ship);
            return scope.has(key) || scope.has(`${m.type}.groups`) || scope.has(`moduleMissions.${m.id}.${effect.field}`);
          }).slice(0, 2).map(r => ({ id: r.id, when: r.when })) });
      }
    }
    const packet = evaluate ? captainPolicyProbe(view, ship, program, patch, command, projected, context.boundaryUnavailable) : null;
    const responses = (evaluate ? deps.CaptainOrders.rehearse(program, packet.packet, packet.review) :
      (program.responses || []).map(r => ({ id: r.id, trigger: r.when, reason: "recheck-at-trigger",
        threshold: r.payloadDefense ? deps.Reflexes.payloadThreshold(r.payloadDefense) : r.when,
        writes: [...deps.Commands.responseScope(r, ship).keys()].join(",") || "none" }))).map(r => ({
      ...ctx.pick(r, ["id", "trigger", "threshold", "wouldFire", "reason", "writes", "remaining"]),
      ...(r.acquisition ? { acquisition: r.acquisition } : {}),
      ...(r.nearMisses?.length ? { nearMisses: r.nearMisses, omittedNearMisses: r.omittedNearMisses } : {}),
    }));
    const coverage = deps.CaptainOrders.liveCoverage(program, ship);
    const correctiveCall = coverage.degraded && pruneCaptainCall(view, ship.id, context);
    const shadowCorrection = evaluate && view.scope === "commander" && shadowed.some(r => !r.owner.startsWith("rule")) &&
      context.shadowCaptainCorrection?.(ctx.snapshot(view), ship.id);
    const out = { shipId: ship.id, status: policyChanged ? "staged-not-installed" :
      briefingStaged ? view.source.submitted ? "sealed" : "staged" : "installed",
      coverage: { ...coverage, unavailable: coverage.unavailable.slice(0, 4),
        omitted: Math.max(0, coverage.unavailable.length - 4),
        ...(correctiveCall ? { correctiveCall } : {}) },
      directive: { source: { ...source, shipIds: source.shipIds?.slice(0, 8),
        ...(source.shipIds?.length > 8 ? { omittedShipIds: source.shipIds.length - 8 } : {}) },
        ...(program.briefing ? { briefing: program.briefing.slice(0, 160), omittedBriefingCharacters: Math.max(0, program.briefing.length - 160) } : {}),
        text: (program.orders || deps.CaptainOrders.defaultOrders).slice(0, 160),
        omittedCharacters: Math.max(0, (program.orders || "").length - 160) },
      authority: { source: program.authoritySource || source.kind, ...program.authority },
      watch: { enabled: program.mode !== "hold" && !!program.watch,
        options: (program.watch?.options || []).slice(0, 3).map(o => o.id),
        wakes: (program.watch?.wakeWhen || []).slice(0, 3).map(w => ({ id: w.id,
          condition: w.condition?.type === "text" ? { type: "text", text: w.condition.text.slice(0, 100),
            omittedCharacters: Math.max(0, w.condition.text.length - 100) } :
            w.condition || w.description?.slice(0, 100) })),
        omittedOptions: Math.max(0, (program.watch?.options?.length || 0) - 3),
        omittedWakes: Math.max(0, (program.watch?.wakeWhen?.length || 0) - 3) },
      shadowed: shadowed.slice(0, 4).map(row => ({ ...row, modules: row.modules.slice(0, 4),
        ...(row.modules.length > 4 ? { omittedModuleIds: row.modules.length - 4 } : {}) })),
      omittedShadowed: Math.max(0, shadowed.length - 4),
      responses: responses.slice(0, 3), omittedResponses: Math.max(0, responses.length - 3),
      nearMisses: captainTriggerReport(view, ship),
      ...(shadowCorrection ? { correction: { ...shadowCorrection,
        effect: "Reapplies authored hull values through groups/module overrides at seal; preserves group membership and installed reflexes." } } : {}),
      detail: { kind: "ship", id: ship.id, facet: "captain-timeline" } };
    while (ctx.bytes(out) > 3000 && out.responses.length) { out.responses.pop(); out.omittedResponses++; }
    while (ctx.bytes(out) > 3000 && out.shadowed.length) { out.shadowed.pop(); out.omittedShadowed++; }
    while (ctx.bytes(out) > 3000 && out.nearMisses.rows.length) { out.nearMisses.rows.pop(); out.nearMisses.omitted++; }
    while (ctx.bytes(out) > 3000 && out.coverage.unavailable.length > 1) { out.coverage.unavailable.pop(); out.coverage.omitted++; }
    return out;
  }
function planSummary(view, command = {}, review = null) {
    command ||= {};
    const captainLabel = (program, context) => {
      const cls = deps.CaptainOrders.programClass(program, context);
      return ["not-required", "installed", "compiled"].includes(cls.compile) ? cls.tier : `${cls.tier} (${cls.compile})`;
    };
    const installedOwn = view.scope === "commander" && Array.isArray(view.source?.own) ? view.source.own : view.own;
    const projected = deps.Commands.projectTopology(installedOwn, command);
    const rows = projected.filter(ship => ship.alive !== false && (!ship.inventory || ship.inventory.some(m => m.hp > 0))).map(ship => {
      const installedShip = installedOwn.find(s => s.id === ship.id) || ship;
      const groups = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
      const flight = groups.findLast(g => g.flight)?.flight, captain = groups.findLast(g => g.captain)?.captain;
      const avoidance = groups.findLast(g => g.systems?.surfaceAvoidance !== undefined)?.systems.surfaceAvoidance;
      const fields = [...new Set(groups.flatMap(g => Object.keys(g).filter(k => k !== "shipIds")))];
      const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.filter(m => m.type === type).length;
      const decision = groups.some(deps.Commands.hasOrder) ? "new-order" : command.hold?.includes(ship.id) ? "hold" :
        command.continue?.includes(ship.id) ? "continue" : "unaddressed";
      const idle = deps.Commands.taskSummary(ship, view.time, view).task === "idle-coast";
      const conversation = ship.officerRouting?.mode === "captain-default" || ship.officerRouting?.available?.conversation === true;
      const reviewed = review?.ships?.find(r => r.shipId === ship.id);
      const obstruction = reviewed?.warnings?.find(w => w.code === "OWN_SHIELD_FIRE_OBSTRUCTION");
      const shieldLaser = !has("shield") || !has("laser") ? "n/a" : obstruction ?
        obstruction.compatibility === "partial" ? `partial ${Math.round(obstruction.compatibleFraction * 100)}% clear` : "shield blocks fire" : "compatible";
      const nextFlight = flight || ship.flight;
      const legs = nextFlight?.mode === "sequence" ? nextFlight.legs || [] : [nextFlight];
      const captureLeg = legs.find(l => l?.mode === "capture");
      const orbitBody = legs.find(l => l?.mode === "orbit" && l.bodyId)?.bodyId;
      const moduleCapture = live.some(m => m.type === "capture" && (m.mission || m.captureState?.flight)?.mode === "capture");
      const cargo = live.filter(m => m.cargo).length;
      const capture = !has("capture") ? captureLeg ? "ordered, no live capture module" : "n/a" :
        captureLeg ? `${flight ? "staged" : "standing"}: capture tasked at ${captureLeg.bodyId || captureLeg.cargoId || "site"}` :
        moduleCapture ? "module task" : orbitBody ? `orbit only at ${orbitBody} — no capture tasked${cargo ? `; ${cargo} cargo held` : ""}` :
        cargo ? `${cargo} cargo held` : `${has("capture")} idle`;
      const effective = effectiveCaptain(view, ship, command, projected, false);
      return [ship.id, decision, `${flightLabel(installedShip.flight)}${idle ? " (idle)" : ""}${installedShip.systems?.surfaceAvoidance === false ? " · collision avoidance off" : ""}`,
        `${flight ? flightLabel(flight) : decision === "unaddressed" ? "needs order" : "unchanged"}${avoidance === undefined ? "" : ` · collision avoidance ${avoidance ? "on" : "off"}`}`,
        captainLabel(installedShip.captain?.program, { compilation: installedShip.captain?.compilation, installed: true, conversation }),
        captain ? captainLabel(captain, { conversation, compiler: ship.officerRouting?.available ? !!ship.officerRouting.available.conversation : undefined }) :
          fields.includes("briefing") ? "briefing only" : "unchanged",
        shieldLaser, capture, deps.Commands.moduleOrderLine(deps.Commands.moduleOrderPreview(ship, groups.at(-1) || null, stagedProgram(ship, groups))),
        `${reviewed?.blockers?.length || 0}/${reviewed?.warnings?.length || 0}`,
        `${effective.directive.source.kind}; ${effective.coverage.degraded ? `eligible:${effective.coverage.eligible}/${effective.coverage.prepared}; ` : ""}${effective.coverage.unavailable.map(r => `${r.id}:${r.reason}`).join(",") || effective.responses.map(r => `${r.id}:${r.threshold || r.trigger}->${r.writes}`).join(",") || "no prepared reflex"}; shadows:${effective.shadowed.length + effective.omittedShadowed}; inspect ship captain-timeline`];
    });
    const order = ["unaddressed", "new-order", "hold", "continue"];
    rows.sort((a, b) => order.indexOf(a[1]) - order.indexOf(b[1]) || String(a[0]).localeCompare(String(b[0])));
    return { rollout: { duration: command.duration ?? null, ...(command.continueWindows !== undefined ? { continueWindows: command.continueWindows } : {}) },
      columns: ["shipId", "decision", "flightInstalledNow", "flightAtBoundary", "captainInstalledNow", "captainAtBoundary", "shieldLaser", "capture", "modulesAtBoundary", "blockers/warnings", "effectiveCaptain"],
      rows, total: rows.length,
      meaning: "InstalledNow acts until this boundary resolves; AtBoundary installs only after seal, when the rollout starts. unchanged keeps installed orders and clocks." };
  }
function guidanceRefreshExample(warnings) {
    let best, receiver, sensor, priority = -1, total = 0;
    for (const warning of warnings) {
      if (warning.code !== "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED") continue;
      total++;
      for (const candidate of warning.receivers || []) for (const aperture of candidate.sensors) {
        if (!aperture.firstFailedSample) continue;
        const score = (warning.responseId ? 0 : 4) + (candidate.shipId === warning.shipId ? 2 : 0) +
          Number(aperture.cue === candidate.contactId);
        if (score > priority) { priority = score; best = warning; receiver = candidate; sensor = aperture; }
      }
    }
    if (!best) return null;
    return { ...ctx.pick(best, ["shipId", "legIndex", "responseId", "horizonSeconds"]), blocking: false,
      delivered: { receiverId: receiver.shipId, ...ctx.pick(receiver, ["contactId", "kind", "observedAt"]) },
      aperture: { ...ctx.pick(sensor, ["moduleId", "groupId", "cue"]), ...sensor.firstFailedSample },
      omittedWarnings: total - 1, omittedReceivers: best.receivers.length - 1 + (best.omittedReceivers || 0),
      basis: "Current delivered evidence; future aperture uses sampled constant velocity, not the planned trajectory or new returns.",
      review: best.scheduledSensor ?
        "See validate_draft detail:true warnings for the scheduled retask excluded here, or accept the conditional risk." :
        "See validate_draft detail:true warnings; check the cue, consider widening, or accept conditional risk. Wider sensing does not guarantee a return.",
    };
  }
function retainGuidanceRefresh(result, refresh, budget) {
    if (!refresh || (result.guidanceRefresh && ctx.bytes(result) <= budget)) return result;
    delete result.guidanceRefresh;
    const row = result.byCode.find(r => r.severity === "warning" && r.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
    const codeSummary = { ...row, sample: {
      ...ctx.pick(refresh, ["shipId", "legIndex", "responseId"]), delivered: refresh.delivered,
      ...(refresh.aperture.cue === refresh.delivered.contactId ? { matchingCue: true } : {}),
      nominalCvAperture: ctx.pick(refresh.aperture, ["cause", "secondsFromBoundary", "widthRad", "requiredWidthRad"]),
      review: "Check detail:true before changing cue/width. CV aperture is not plotted flight or a detection forecast.",
    } };
    delete codeSummary.message;
    const compact = { ...result, byCode: result.byCode.map(r => r === row ? codeSummary : r),
      omitted: { ...result.omitted } };
    // Keep blocker rows and exact-review links; empty panels already defer to those links.
    for (const field of ["threats", "sensorCues", "readiness", "shields", "defence"]) {
      if (ctx.bytes(compact) <= budget) break;
      if (compact[field]?.rows?.length === 0) {
        compact.omitted[field] = compact[field].omitted;
        delete compact[field];
      }
    }
    if (ctx.bytes(compact) > budget && compact.plan?.rows.length === 0)
      compact.plan = ctx.pick(compact.plan, ["rollout", "omitted"]);
    if (ctx.bytes(compact) > budget && compact.captainPolicy?.length === 0) delete compact.captainLatency;
    const topology = compact.postReconfiguration;
    if (ctx.bytes(compact) > budget && topology && !topology.invalidAddresses.length && !topology.omittedInvalidAddresses) {
      compact.postReconfiguration = { ...topology, basis: "Proposed; geometry and coupling rechecked at seal." };
      delete compact.postReconfiguration.recovery;
    }
    if (ctx.bytes(compact) > budget && compact.reflexGaps?.groups.length) {
      const { groups, omittedGroups, detail } = compact.reflexGaps;
      compact.reflexGaps = { groups: groups.slice(), omittedGroups, detail };
      while (compact.reflexGaps.groups.length && ctx.bytes(compact) > budget) {
        compact.reflexGaps.groups.pop();
        compact.reflexGaps.omittedGroups++;
      }
    }
    return ctx.bytes(compact) <= budget ? compact : result;
  }
function validationSummary(full, budget = 4096) {
    const exactReview = { tool: "read_draft", arguments: { draftId: full.draftId, facet: "validation" } };
    const diagnosticFields = ["forecast", "routeAssessment", "stations", "formations", "targetSources", "contactResolutions", "captainPolicy"]
      .filter(key => Array.isArray(full[key]) ? full[key].length : full[key] && Object.keys(full[key]).length);
    const expandedDiagnostics = { tool: "validate_draft",
      arguments: { draftId: full.draftId, snapshotId: full.snapshotId, detail: true },
      ...(diagnosticFields.length ? { fields: diagnosticFields } : {}) };
    const review = full.review, key = row => `${row.code}|${row.shipId ?? (row.shipIds || []).join(",")}|${
      row.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED" ? `${row.legIndex}|${row.responseId ?? ""}` : row.message ?? ""}`;
    const issues = [...(full.issues || []), ...(review?.globalBlockers || []).filter(i => !(full.issues || []).some(j => key(j) === key(i)))];
    const seen = new Set(), warnings = [], information = [];
    for (const row of [...(full.warnings || []), ...(full.information || []),
      ...(review?.ships || []).flatMap(h => [...h.warnings, ...(h.information || [])].map(w => ({ shipId: h.shipId, ...w })))]) {
      if (seen.has(key(row))) continue;
      seen.add(key(row)); (row.severity === "information" ? information : warnings).push(row);
    }
    const warningPriority = w => w.dropsCaptureEligibility ? -1 :
      w.code === "OWN_SHIELD_FIRE_OBSTRUCTION" ? 0 : w.code === "WEAPON_RANGE_INADEQUATE" ? 2 : 1;
    warnings.sort((a, b) => warningPriority(a) - warningPriority(b));
    const groups = new Map();
    for (const [severity, rows] of [["blocker", issues], ["warning", warnings], ["information", information]]) for (const row of rows) {
      const flightSource = row.code === "STRIKE_TERMINAL_RISK" ? row.flightSource : undefined;
      const id = `${severity}:${row.code ?? "UNSPECIFIED"}${flightSource ? `:${flightSource}` : ""}${row.dropsCaptureEligibility ? ":flight-loss" : ""}`;
      if (!groups.has(id)) groups.set(id, { severity, code: row.code ?? "UNSPECIFIED", flightSource, count: 0, shipIds: new Set(), rows: [] });
      const group = groups.get(id); group.count++; group.rows.push(row);
      for (const shipId of [row.shipId, ...(row.shipIds || [])].filter(Boolean)) group.shipIds.add(shipId);
    }
    const hulls = {};
    for (const row of review?.ships || []) {
      (hulls[row.change] ||= []).push(row.shipId);
      if (row.flight === "replaced") (hulls.flightReplaced ||= []).push(row.shipId);
    }
    const plan = review?.plan;
    const reflexGaps = warnings.filter(w => w.code === "NO_PREPARED_REFLEXES");
    const shieldRows = (review?.ships || []).filter(r => r.shieldTimeline);
    const effectiveModules = (review?.ships || []).reduce((n, ship) => n + (ship.effectiveOrders?.rows.length || 0), 0);
    const routesForRisk = [...(full.forecast || []), ...(full.routeAssessment?.paths || [])];
    const impacts = [...issues, ...warnings].filter(w => isSurfaceImpact(w.code));
    const geometryLosses = routesForRisk.filter(p => p.captureApproach?.continuity?.firstLoss);
    const riskThreats = full.routeThreats ?? routesForRisk.map(ctx.routeThreatSummary);
    const tacticalRisk = !routesForRisk.length && !riskThreats.length && !impacts.length &&
      !ctx.finite(review?.sealReview?.objective?.slackSeconds) && !review?.rescueReadiness?.length ? { status: "unassessed" } : {
        forecastImpacts: impacts.length || null,
        geometryLosses: geometryLosses.length || (routesForRisk.length && routesForRisk.every(p => p.captureApproach?.continuity) ? 0 : null),
        deliveredExposure: riskThreats.some(r => r.laser?.maxPossibleSeconds > 0 || r.payload?.maxPossibleSeconds > 0) ?
          "inside-delivered-threat-envelope" : riskThreats.some(r => r.status === "conditional-reference-screen") ?
            "conditional-screen; remainder-unassessed" : "unassessed",
        objectiveSlackSeconds: review?.sealReview?.objective?.slackSeconds ?? null,
        ...(review?.rescueReadiness?.length ? { rescueRisks: review.rescueReadiness.filter(r => r.chain?.risk.length).length ||
          (review.rescueReadiness.some(r => r.chain?.status === "incomplete") ? null : 0) } : {}),
      };
    const result = { valid: full.valid,
      ...(full.spent === undefined && !full.defaults ? {
        legality: full.valid === true ? "valid-not-safe" : full.valid === false ? "blocked" : "not-validated", tacticalRisk } : {}),
      ...(review?.sealReview ? { sealReview: compactSealReview(review.sealReview) } : {}),
      ...(warnings.some(w => w.code === "SKIRMISH_PLACEMENT_FIXED") ? {
        deploymentPlacement: warnings.filter(w => w.code === "SKIRMISH_PLACEMENT_FIXED").map(w => ({
          code: w.code, applies: "scenario-fixed spawn; requested offsets do not apply", spacingKm: w.spacingKm,
          affectedHulls: w.shipIds?.length ?? 0, recovery: w.recovery,
          detail: "validate_draft detail:true warnings[].positions: requested/applied world coordinates",
        })) } : {}),
      ...(full.formed?.length ? { formedDeployment: { leads: full.formed.length,
        slots: full.formed.reduce((n, row) => n + row.slots.length, 0),
        detail: "validate_draft detail:true formed[] gives every ship ID, laser posture and exact pose." } } : {}),
      ...(plan ? { plan: { ...plan, rows: [], omitted: 0 } } : {}),
      ...ctx.pick(full, ["spent", "unspent", "duration", "forecastCoverage", "mustSee", "firstBlocker", "recovery"]),
      ...(full.defaults?.length ? { defaults: { rows: [], total: full.defaults.length, omitted: full.defaults.length,
        meaning: "Filled omitted deployment settings; explicit values are unchanged. detail:true returns every value." } } : {}),
      commitOccurred: false, ...ctx.pick(full, ["draftId", "revision", "snapshotId", "hash"]),
      ...(full.captainCompilation ? { captainCompilation: full.captainCompilation } : {}),
      ...((full.captainCoverage || review?.captainCoverage) ? { captainCoverage: full.captainCoverage || review.captainCoverage } : {}),
      blockers: issues.length, warningCount: warnings.length, ...(information.length ? { informationCount: information.length } : {}),
      ...(review?.coverage?.postReconfiguration ? { postReconfiguration: {
        ...review.coverage.postReconfiguration, hulls: review.coverage.postReconfiguration.hulls.slice(0, 4),
        omittedHulls: Math.max(0, review.coverage.postReconfiguration.hulls.length - 4),
        invalidAddresses: review.coverage.postReconfiguration.invalidAddresses.slice(0, 8),
        omittedInvalidAddresses: Math.max(0, review.coverage.postReconfiguration.invalidAddresses.length - 8) } } : {}),
      ...(reflexGaps.length ? { reflexGaps: { groups: reflexGaps.slice(0, 2).map(w => ({
        validPresets: w.validPresets, ...(w.correctiveCall ? { correctiveCall: w.correctiveCall } : { shipIds: w.shipIds }),
        ...(w.validWithParams ? { requires: w.validWithParams } : {}) })),
        omittedGroups: Math.max(0, reflexGaps.length - 2), detail: "validate_draft detail:true warnings" } } : {}),
      byCode: [...groups.values()].map(g => {
        const links = [...new Map(g.rows.filter(row => row.inspect).map(row => [JSON.stringify(row.inspect), row.inspect])).values()];
        return { severity: g.severity, code: g.code, count: g.count, shipIds: [...g.shipIds].sort(),
          ...(g.rows.some(row => row.dropsCaptureEligibility) ? {
            dropsCaptureEligibility: true, message: "Flight replacement stops active capture and contest eligibility. Omit flight to continue." } : {}),
          ...(g.flightSource ? { flightSource: g.flightSource } : {}),
          ...(["CAPTAIN_SETTING_SHADOWED", "EFFECTIVE_SETTING_SHADOWED"].includes(g.code) ? { winning: g.rows.slice(0, 2).map(row => ({
            ship: row.shipId, field: `${row.system}.${row.field}`, value: ctx.bytes(row.effective ?? null) <= 120 ? row.effective ?? null :
              { detail: "effective-orders: exact value" }, owner: row.writer ||
                `${row.owner?.kind || "unknown"}${row.owner?.id ? ":" + row.owner.id : ""}`,
            next: row.nextTrigger?.length ? row.nextTrigger.map(r => [r.id, r.when, r.below ?? null]) : "commander change",
          })), omittedSettings: Math.max(0, g.rows.length - 2) } : {}),
          ...(links.length ? { inspect: links.slice(0, 3), omittedInspectLinks: Math.max(0, links.length - 3) } : {}),
          ...(g.code === "BODY_LAYER" && g.rows[0].correctiveCall ||
              g.code === "PREDICTED_GOAL_TIMEOUT" && g.rows[0].condition ? ctx.pick(g.rows[0],
            ["shipId", "legIndex", "condition", "gap", "recovery", "correctiveCall"]) : {}) };
      }),
      ...(Object.keys(hulls).length ? { hulls } : {}),
      ...(shieldRows.length ? { shields: { rows: [], omitted: shieldRows.length,
        detail: exactReview } } : {}),
      ...(review?.ships?.length ? { defence: { rows: [], omitted: review.ships.length,
        detail: "inspect officers defence by own ship ID" } } : {}),
      ...(full.forecast ? { forecast: full.forecast.map(f => [f.shipId, f.status ?? null]) } : {}),
      ...(full.routeAssessment ? { routes: full.routeAssessment.paths.map(p => [p.shipId, p.goalReachedAt]) } : {}),
      ...(full.captainPolicy ? { captainPolicy: [],
        captainLatency: "reflex: no model, next own review; Decision1 (warm): ~0.3–1 s wall, 0 s simulated; captain: ~25–60 s wall, applies wake + rounds×5 s simulated. The match pauses while officers decide: wall time is session time, not enemy time." } : {}),
      issues: [], warnings: [], ...(information.length ? { information: [] } : {}), ...(full.stations?.length ? { stations: [] } : {}),
      omitted: { issueRows: 0, warningRows: 0, ...(information.length ? { informationRows: 0 } : {}), ...(full.captainPolicy ? { captainRows: full.captainPolicy.length } : {}),
        ...(effectiveModules ? { effectiveModules } : {}),
        ...(full.stations?.length ? { stationRows: full.stations.length } : {}) },
      detail: review ? exactReview : expandedDiagnostics,
      ...(review && diagnosticFields.length ? { diagnostics: expandedDiagnostics } : {}),
      next: full.next };
    const refresh = guidanceRefreshExample(warnings);
    if (refresh) {
      result.guidanceRefresh = refresh;
      if (ctx.bytes(result) > budget) delete result.guidanceRefresh;
    }
    if (result.formedDeployment) {
      const weapons = Object.fromEntries(full.formed.flatMap(({ shipId, lead, slots }) =>
        [[shipId, lead.laserPosture], ...slots.map(slot => [slot.shipId, slot.laserPosture])]));
      const summary = result.formedDeployment, total = Object.keys(weapons).length;
      summary.weapons = {};
      let available = Math.max(0, budget - ctx.bytes(result) - 128), count = 0;
      for (const [id, posture] of Object.entries(weapons)) {
        available -= ctx.bytes({ [id]: posture });
        if (available < 0) break;
        summary.weapons[id] = posture;
        count++;
      }
      if (count < total) summary.omittedWeapons = total - count;
    }
    if (result.tacticalRisk && result.sealReview) delete result.sealReview.execution;
    if (full.routeThreats || full.forecast || full.routeAssessment) {
      const routes = full.routeThreats ?? [...(full.forecast || []), ...(full.routeAssessment?.paths || [])].map(ctx.routeThreatSummary);
      result.threats = { assessment: routes.length ? "conditional-reference-screen" : "not-assessed-no-route-forecast",
        assumptions: ctx.readinessAssumptions,
        references: { laserKm: routes[0]?.laser?.referenceReachKm ?? null, payloadBlastKm: routes[0]?.payload?.referenceBlastRadiusKm ?? null },
        columns: ["ship", "through", "knownLaserFirstPossibleAt", "maxLaserExposureSeconds", "knownPayloadFirstPossibleAt", "maxPayloadExposureSeconds"],
        rows: [], total: routes.length, omitted: routes.length,
        meaning: "Delivered CV/3sigma reference envelopes, not hard limits or survival. Null is unassessed.",
        detail: "validate_draft detail:true routeThreats; inspect_preview coordination" };
      for (const route of routes.slice(0, 4)) {
        result.threats.rows.push([route.shipId, route.through,
          route.laser?.firstPossibleExposureAt ?? null, route.laser?.maxPossibleSeconds ?? null,
          route.payload?.firstPossibleExposureAt ?? null, route.payload?.maxPossibleSeconds ?? null]);
        if (ctx.bytes(result) > budget * .8) { result.threats.rows.pop(); break; }
        result.threats.omitted--;
      }
    }
    const readiness = [...(review?.rescueReadiness || []), ...(review?.terminalReadiness || [])];
    const unresolvedTargets = warnings.filter(row => row.code === "LASER_TARGET_UNRESOLVED")
      .flatMap(row => (row.targetIds || [row.targetId]).filter(Boolean).map(id => [row.shipId, id]));
    if (unresolvedTargets.length) {
      result.unresolvedTargets = { columns: ["ship", "designation"], rows: unresolvedTargets.slice(0, 8),
        total: unresolvedTargets.length, omitted: Math.max(0, unresolvedTargets.length - 8),
        detail: "validate_draft detail:true warnings[].targetIds" };
      while (result.unresolvedTargets.rows.length > 1 && ctx.bytes(result) > budget * .85) {
        result.unresolvedTargets.rows.pop(); result.unresolvedTargets.omitted++;
      }
    }
    if (readiness.length) {
      result.readiness = { total: readiness.length, rows: [], omitted: readiness.length,
        detail: exactReview };
      for (const row of readiness) {
        result.readiness.rows.push(ctx.compactReadiness(row));
        if (ctx.bytes(result) > budget * .6) { result.readiness.rows.pop(); break; }
        result.readiness.omitted--;
      }
    }
    if (reflexGaps.length && result.captainCoverage) {
      result.captainCoverage = { ...result.captainCoverage };
      delete result.captainCoverage.reflexExample;
    }
    // The per-hull plan leads, within about half the budget; detail:true returns review.plan unabridged.
    for (const row of plan?.rows || []) {
      result.plan.rows.push(row);
      if (ctx.bytes(result) > budget * .55) { result.plan.rows.pop(); break; }
    }
    if (plan) result.plan.omitted = plan.rows.length - result.plan.rows.length;
    const cues = (review?.ships || []).flatMap(row => (row.sensorCues || []).map(cue => ({ shipId: row.shipId, ...cue })));
    if (cues.length) {
      result.sensorCues = { rows: [], total: cues.length, omitted: cues.length,
        detail: exactReview };
      for (const row of cues) {
        const compact = { ...ctx.pick(row, ["shipId", "moduleId", "cue", "status", "settingsAppliedAt", "evidenceAgeSeconds",
          "cueMeasurementAt", "cueOriginalAgeSeconds", "independentAgeSeconds", "staleIndependentAcquisition",
          "aperture", "coverage", "likelyCauses", "fresherEvidence"]),
          snr: ctx.pick(row.snr, ["quantity", "expected", "threshold", "lastMeasured", "lastMeasuredChannel"]), detail: "detail:true sensorCues for conditional SNR basis/recovery" };
        result.sensorCues.rows.push(compact);
        if (ctx.bytes(result) > budget * .75) { result.sensorCues.rows.pop(); break; }
        result.sensorCues.omitted--;
      }
    }
    const gates = full.fireGates || review?.ships?.map(r => r.fireGates).filter(Boolean) || [];
    if (gates.length) {
      const cells = gates.flatMap(g => g.rows.map(r => [g.shipId, r.requestedId, r.localId, r.evidence.source,
        r1(r.evidence.age), r.evidence.orderAgeStopSeconds, r.evidence.effectiveAgeStopSeconds, r.evidence.ageGate,
        r.standardProbability.result, ctx.finite(r.standardProbability.value) ? +r.standardProbability.value.toPrecision(4) : null,
        r.standardProbability.basis ?? "unknown", r.standardProbability.policy ?? null,
        r.standardProbability.contactId ?? r.localId,
        r.standardProbability.evidenceEpoch ?? r.evidence.observedAt ?? null,
        r.standardProbability.evaluatedAt ?? g.at ?? null, r.reach.result ?? "unknown",
        r1(r.reach.rangeKm), r.lane.result, r.status]));
      result.fireGates = { columns: ["ship", "priorityId", "localAlias", "source", "originalAgeS", "orderStopS", "effectiveStopS",
        "age", "probabilityGate", "selectedAimProbability", "probabilityBasis", "firePolicy", "probabilityLocalId", "probabilityEvidenceEpoch",
        "probabilityEvaluatedAt", "reach", "rangeKm", "lane", "status"], rows: [],
        omittedTargets: cells.length + gates.reduce((n, g) => n + g.omittedTargets, 0),
        details: "validate_draft detail:true fireGates; inspect ship/acquisition for receiver gates",
        ...(gates.some(g => g.unlisted) ? { qualifyingUnlisted: gates.filter(g => g.unlisted).slice(0, 4).map(g => ({ ship: g.shipId,
          ids: g.unlisted.eligible.map(r => r.localId), allListedIneligible: !!g.unlisted.allListedIneligible })) } : {}) };
      for (const row of cells) {
        result.fireGates.rows.push(row); result.fireGates.omittedTargets--;
        if (ctx.bytes(result) > budget * .85) { result.fireGates.rows.pop(); result.fireGates.omittedTargets++; break; }
      }
    }
    if (full.hazards) {
      result.hazards = full.hazards;
      if (ctx.bytes(result) > budget * .75) result.hazards = { counts: Object.fromEntries(["surface", "contacts", "friendlyBeam", "blast"]
        .map(k => [k, full.hazards[k]?.length ?? 0])), omitted: full.hazards.omitted ?? 0, detail: "validate_draft detail:true hazards" };
    }
    for (const policy of full.captainPolicy || []) {
      result.captainPolicy.push(policy.card || policyLine(policy));
      result.omitted.captainRows--;
      if (ctx.bytes(result) > budget) { result.captainPolicy.pop(); result.omitted.captainRows++; }
    }
    // Full rows are added blockers first while the routine answer stays bounded;
    // byCode above already names every code, hull and count.
    for (const row of full.defaults || []) {
      result.defaults.rows.push(row);
      if (ctx.bytes(result) > budget * .6) { result.defaults.rows.pop(); break; }
    }
    if (result.defaults) result.defaults.omitted -= result.defaults.rows.length;
    for (const [field, rows, omitted] of [["issues", issues, "issueRows"], ["warnings", warnings, "warningRows"], ["information", information, "informationRows"]]) for (const row of rows) {
      if (row.code === "NO_PREPARED_REFLEXES") { result.omitted[omitted]++; continue; }
      result[field].push(row);
      if (ctx.bytes(result) > budget) {
        if (field === "issues" && result.guidanceRefresh) {
          delete result.guidanceRefresh;
          if (ctx.bytes(result) <= budget) continue;
          result.guidanceRefresh = refresh;
        }
        result[field].pop();
        if (field === "warnings") {
          const compact = ctx.pick(row, ["code", "reason", "shipId", "shipIds", "moduleIds", "path", "targetId", "targetIds", "message", "recovery", "removed",
            "contactId", "tcaSeconds", "missKm", "sigmaKm", "flightSource", "dropsCaptureEligibility"]);
          compact.omittedFields = Object.keys(row).filter(k => !Object.hasOwn(compact, k)).length;
          compact.detail = "validate_draft detail:true warnings";
          result[field].push(compact);
          if (ctx.bytes(result) <= budget) continue;
          result[field].pop();
        }
        result.omitted[omitted]++;
      }
    }
    for (const row of shieldRows.slice(0, 3)) {
      result.shields.rows.push(row.shieldTimeline.summary);
      if (ctx.bytes(result) > budget) { result.shields.rows.pop(); break; }
      result.shields.omitted--;
    }
    for (const row of review?.ships || []) {
      if (!row.defence) continue;
      result.defence.rows.push(row.defence);
      if (ctx.bytes(result) > budget) { result.defence.rows.pop(); break; }
      result.defence.omitted--;
    }
    const rowsFor = [...groups.values()];
    for (const [i, group] of result.byCode.entries()) {
      if ((group.severity === "blocker" ? result.issues : group.severity === "information" ? result.information : result.warnings)
        ?.some(r => (r.code ?? "UNSPECIFIED") === group.code && !!r.dropsCaptureEligibility === !!group.dropsCaptureEligibility &&
          (!group.flightSource || r.flightSource === group.flightSource))) continue;
      if (group.message) continue;
      group.message = String(rowsFor[i].rows[0].message ?? "").slice(0, 160);
      if (ctx.bytes(result) > budget) delete group.message;
    }
    for (const station of full.stations || []) {
      result.stations.push(ctx.pick(station, ["shipId", "legIndex", "bodyId", "epoch", "point",
        "predictedAt", "timeToReach", "requiredAcceleration", "availableAcceleration", "emergencyPower"]));
      result.omitted.stationRows--;
      if (ctx.bytes(result) > budget) { result.stations.pop(); result.omitted.stationRows++; }
    }
    const doctrineReviews = (review?.ships || []).filter(ship => ship.effectiveOrders?.doctrines?.length);
    if (doctrineReviews.length) {
      result.doctrines = { rows: [], omitted: doctrineReviews.length, detail: exactReview };
      for (const ship of doctrineReviews.slice(0, 4)) {
        const doctrines = ship.effectiveOrders.doctrines;
        result.doctrines.rows.push({ shipId: ship.shipId, status: ship.fields.includes("captain") ? "draft-not-installed" : "installed",
          active: doctrines.find(d => d.active) ?? null, total: doctrines.length });
        result.doctrines.omitted--;
        if (ctx.bytes(result) > budget) { result.doctrines.rows.pop(); result.doctrines.omitted++; break; }
      }
      if (ctx.bytes(result) > budget) delete result.doctrines;
    }
    const tableRows = (review?.ships || []).flatMap(ship => (ship.effectiveOrders?.rows || []).map(row => ({ shipId: ship.shipId, ...row })));
    if (tableRows.length) {
      result.effectiveOrders = { rows: [], totalModules: tableRows.length, omittedModules: tableRows.length,
        inspect: { kind: "ship", facet: "captain-timeline", id: tableRows[0].shipId },
        detail: exactReview };
      if (ctx.bytes(result) > budget) {
        delete result.effectiveOrders;
      } else for (const row of tableRows) {
        if (result.effectiveOrders.rows.length >= 3) break;
        const compact = { ...ctx.pick(row, ["shipId", "moduleId", "type", "authored", "effective", "writer", "shadows"]),
          ...(row.conditional ? { next: row.conditional.map(r => [r.id, r.when]) } : {}),
          ...(row.blocked ? { blocked: row.blocked.map(r => [r.id, r.reason]) } : {}) };
        result.effectiveOrders.rows.push(compact);
        result.effectiveOrders.omittedModules--;
        if (ctx.bytes(result) > budget) {
          result.effectiveOrders.rows.pop(); result.effectiveOrders.omittedModules++; break;
        }
      }
      result.omitted.effectiveModules = result.effectiveOrders?.omittedModules ?? tableRows.length;
    }
    return retainGuidanceRefresh(result, refresh, budget);
  }
function planHazards(view, command = {}, full = {}, limit = 4) {
    const rows = [...(full.issues || []), ...(full.warnings || [])], horizon = command.duration ?? 600;
    const blast = view.rules?.combat?.blastRadius ?? view.rules?.blastRadius ?? 12;
    const live = view.own.filter(s => s.alive !== false && [s.x, s.y].every(ctx.finite));
    const remaining = ship => {
      const flight = (command.groups || []).find(g => (g.shipIds || []).includes(ship.id))?.flight;
      return deps.Commands.remainingExecutableLegs(flight ? { ...ship, flight, flightProgress: undefined } : ship,
        flight ? undefined : view.time);
    };
    const cpa = (a, b, start = 0) => {
      const dx = b.x - a.x, dy = b.y - a.y, vx = (b.vx || 0) - (a.vx || 0), vy = (b.vy || 0) - (a.vy || 0), v2 = vx * vx + vy * vy;
      const t = Math.min(horizon, Math.max(start, v2 > 0 ? -(dx * vx + dy * vy) / v2 : 0));
      return { t, d: Math.hypot(dx + vx * t, dy + vy * t), closing: -(dx * vx + dy * vy) > 0 };
    };
    const at = c => { const dt = view.time - (ctx.finite(ctx.measurementEpoch(c)) ? ctx.measurementEpoch(c) : view.time);
      return { ...c, x: c.x + (c.vx || 0) * dt, y: c.y + (c.vy || 0) * dt }; };
    const surface = rows.filter(r => isSurfaceImpact(r.code) || ["CAPTAIN_EVASION_SURFACE_RISK", "FOLD_BOUNDARY_EXCURSION"].includes(r.code))
      .map(r => ({ shipId: r.shipId, code: r.code, ...(r.bodyId ? { bodyId: r.bodyId } : {}),
        ...(r.legIndex !== undefined ? { legIndex: r.legIndex } : {}),
        ...(r.mustSee ? { mustSee: true, blocking: false } : {}),
        ...(ctx.finite(r.predictedTime ?? r.time) ? { at: r1(r.predictedTime ?? r.time) } : {}) }));
    const friendlyBeam = rows.filter(r => r.code === "FRIENDLY_BEAM_OBSTRUCTION").map(r => ({ shooterId: r.shipId, blockerId: r.blockerId,
      lane: r.lane, ...(ctx.finite(r.clearAt) ? { clearAt: r1(r.clearAt) } : {}) }));
    const near = view.rules?.engagementRange ?? 2000, tracks = c => c.kind === "track" &&
      ctx.hasRangedPosition(c) && [c.vx, c.vy].every(ctx.finite) && (ctx.contactAge(view, c) ?? Infinity) <= 180;
    const contacts = live.flatMap(ship => ctx.engagementContacts(view, ship).filter(c => tracks(c) && (c.layer ?? 0) === (ship.layer ?? 0))
      .map(c => { const r = cpa(ship, at(c)); return { shipId: ship.id, contactId: c.id, cpaKm: r1(r.d), cpaInSeconds: r1(r.t), closing: r.closing }; }))
      .filter(r => r.closing && r.cpaKm <= near).map(({ closing, ...r }) => r).sort((a, b) => a.cpaKm - b.cpaKm || a.cpaInSeconds - b.cpaInSeconds);
    const blastRows = live.flatMap(ship => {
      const strike = remaining(ship).find(l => l.mode === "strike");
      if (!strike || !operational(ship, "warhead")) return [];
      const friends = live.filter(f => f.id !== ship.id && (f.layer ?? 0) === (ship.layer ?? 0));
      const out = friends.filter(f => Math.hypot(f.x - ship.x, f.y - ship.y) <= blast)
        .map(f => ({ shipId: ship.id, friendId: f.id, where: "now", distanceKm: r1(Math.hypot(f.x - ship.x, f.y - ship.y)) }));
      const target = ctx.canonicalContact(view, strike.contactId || strike.cargoId, ship.id);
      if (target && tracks(target)) for (const f of friends) {
        const r = cpa(f, at(target));
        if (r.d <= 3 * blast) out.push({ shipId: ship.id, friendId: f.id, where: "target", targetId: target.id, distanceKm: r1(r.d), inSeconds: r1(r.t) });
      }
      return out;
    });
    const all = { surface, contacts, friendlyBeam, blast: blastRows }, result = {};
    let omitted = 0;
    for (const [key, list] of Object.entries(all)) if (list.length) { result[key] = list.slice(0, limit); omitted += Math.max(0, list.length - limit); }
    if (!Object.keys(result).length) return null;
    return { ...result, ...(omitted ? { omitted } : {}), ...(result.blast ? { blastRadiusKm: blast } : {}),
      basis: `Validation route/beam findings; contact and blast rows use own current velocity and delivered constant-velocity estimates over ${horizon} s (no planned burns or enemy manoeuvre). Advisory.` };
  }
function policyLine(p) {
    const hw = Object.entries(p.hardware || {}).map(([k, n]) => `${n}${k}`).join("+") || "no live hardware";
    const blocked = p.options.filter(o => o.status !== "executable-now").slice(0, 3).map(o => `${o.id} ${o.status} ${o.reason}`);
    const escapes = p.reflexes.filter(r => r.escape).map(r => `${r.id} escape ${r.escape.status}` +
      `${r.escape.incomingBearingsCovered ? ` ${r.escape.incomingBearingsCovered} bearings` : ""}${r.escape.reason ? ` (${r.escape.reason})` : ""}`);
    const prose = p.options.filter(o => !o.gates.some(g => g.kind === "predicate")).length;
    const banks = new Map();
    for (const module of p.effective?.modules || []) {
      if (!["shield", "laser"].includes(module.type)) continue;
      const setting = module.settings[module.type === "shield" ? "strategy" : "firePolicy"];
      const overrides = [...new Map(Object.values(module.settings).flatMap(s => s.overrides || [])
        .filter(o => o.id).map(o => [o.id, o])).values()];
      const control = `${setting?.owner?.kind || "commander"} ${module.type === "shield" ? "schedule" : "fire policy"}` +
        (setting?.value ? ` (${setting.value})` : "") +
        overrides.map(o => `; on ${o.condition || o.when}${o.shieldBelow ? `<${o.shieldBelow * 100}%` : o.secondsToEmpty ? `<${o.secondsToEmpty}s` : ""} → ${o.id} (${o.status}); ${o.until || "until replaced"}`).join("");
      const key = `${module.type}: ${control}`;
      if (!banks.has(key)) banks.set(key, []);
      banks.get(key).push(module.id);
    }
    const control = [...banks].map(([label, ids]) => `${label.split(":")[0]} [${ids.slice(0, 16).join(",")}${ids.length > 16 ? `,+${ids.length - 16}` : ""}]: ${label.slice(label.indexOf(":") + 2)}`);
    const footprints = p.reflexes.filter(r => r.footprint).slice(0, 4).map(r => `${r.id} on ${responseTrigger({ when: r.when, ...r.gate })}` +
      ` takes ${r.footprint.takes.join(",") || "nothing"}; leaves ${r.footprint.leaves.join(",") || "nothing"}`);
    return `${p.shipId} [${hw}] ${p.tier || ""}: ${p.counts.options} options (${p.counts.executableNow} now, ${p.counts.notNow} not-now, ${p.counts.blocked} blocked` +
      `${prose ? `; ${prose} gated only by prose chooseWhen` : ""})${blocked.length ? ` ${blocked.join("; ")}` : ""}; ` +
      `${p.reflexes.length} reflexes${escapes.length ? ` (${escapes.join("; ")})` : ""}${footprints.length ? ` [${footprints.join(" | ")}]` : ""}; compile: ${p.compile}` +
      `${p.watchReadiness?.executable === 0 ? `; no executable watch option: ${p.watchReadiness.reason}` : ""}` +
      `${control.length ? `; ${control.join("; ")}` : ""}` +
      (p.reflexes.length ? `; audit: inspect officers ${p.shipId} facet:schedules (paged exact writes/conflicts/readiness)` : "");
  }
function captainPolicyProbe(view, ship, program, patch, command, fleet = view.own, boundaryUnavailable) {
    const projection = deps.hooks.system ? deps.hooks.system.planningProjection(
      officerPlanningSource(view, fleet), { live: ship, fleet, patch, classify: true, unavailable: boundaryUnavailable }, command) : { patch };
    patch = projection.patch;
    const monitor = ship.captain?.responseState?.[0]?.monitor || {};
    const effective = patch && deps.Commands.effectiveCaptainDirective(ship, patch, view.time);
    const review = effective?.policyChanged ? {} : ship.captainReview || { ...monitor, responses: Object.fromEntries(
      (ship.captain?.responseState || []).map(r => [r.id, { ...r.runtime,
        ...(r.effectiveTransition ? { effectiveTransition: r.effectiveTransition } : {}) }])) };
    const staged = projection.staged ?? ship;
    const own = patch ? { ...staged, captainReview: review, captainClocks: undefined,
      captain: { ...staged.captain, clocks: undefined, ...(effective.policyChanged || patch.flight ? { responseState: [] } : {}) } } : staged;
    const evidence = projection.packet || { time: view.time,
      contacts: [...view.contacts.filter(c => view.scope === "receiver" || c.ownerId === ship.id),
        ...Object.values(ship.receivedIntel?.contacts || {})],
      intelligence: view.scope === "receiver" ? view.source.intelligence :
        { survey: ship.receivedIntel?.survey, bearings: ship.receivedIntel?.bearings,
          operations: Object.values(ship.receivedIntel?.operations || {}),
          contactAliases: ship.receivedIntel?.contactAliases, friendly: Object.values(ship.receivedIntel?.friendly || {}) },
      bodies: view.bodies, public: deps.Commands.publicPlanningInputs(view.source) };
    return { packet: { ...evidence, own,
      hpLoss: monitor.hpLoss || 0, lastDamageAt: monitor.lastDamageAt,
      fleetDirective: effective?.directive || (view.scope === "receiver" ? view.source.fleetDirective : ship.captain?.fleetDirective),
      standingOrders: program }, review, patch, unavailable: boundaryUnavailable ?? projection.unavailable, projection };
  }
function missingStandingGuidance(ship, patch) {
    const flight = ctx.active(ship);
    return !patch?.flight && !ship.interceptPlan && (flight.mode === "strike" ||
      flight.mode === "intercept" && flight.profile && flight.profile !== "rendezvous");
  }
function officerPlanningSource(view, fleet) {
    return { ...view.source, time: view.time, bodies: view.bodies, contacts: view.contacts,
      own: view.scope === "receiver" ? view.source.own : fleet };
  }
function officerBoundary(view, command) {
    if (!command?.reconfigure?.length) return { own: view.own };
    if (!deps.hooks.system)
      return { own: deps.Commands.projectTopology(view.own, command), unavailable: "server-preview-required" };
    const { ships, unavailable } = deps.hooks.system.planningProjection(officerPlanningSource(view, view.own),
      { fleet: view.own, retainPolicy: true, allowDraftShape: true }, command);
    return { own: ships, unavailable };
  }
function officerFlightForecast(ship, program, { packet, review, patch, unavailable, projection }) {
    if (!deps.hooks.system || !deps.hooks.captains || ship.alive === false || unavailable || missingStandingGuidance(ship, patch)) return;
    const Captains = deps.hooks.captains, S = deps.hooks.system;
    const world = projection.world ?? S.planningProjection(packet, { live: ship, retainPolicy: true }).world;
    world.ships[0].captainReview = review;
    return Captains.policyView(world, S, world.ships[0], program, patch, true, {
      evidence: packet, effectivePatch: true, stagedShip: projection.world && projection.staged });
  }
function officerRollout(view, ship, command, unavailable) {
    if (!deps.hooks.system) return {};
    if (["receiver-peer-state-unavailable", "standing-guidance-unavailable", "GUIDANCE_INPUT_UNAVAILABLE"].includes(unavailable))
      return { clearance: { status: "unavailable", reason: unavailable } };
    const S = deps.hooks.system;
    const projection = S.planningProjection(officerPlanningSource(view, view.own),
      { fleet: view.own, makeWorld: true, admission: true }, command);
    if (projection.unavailable) return { clearance: { status: "unavailable", reason: projection.unavailable } };
    return S.rehearseClearance(projection.world, ship.side ?? ship.id[0], projection.command, ship.id);
  }
function captainPolicyCard(view, ship, program, authored, { packet, review, patch } = captainPolicyProbe(view, ship, program, authored)) {
    const card = deps.CaptainOrders.policyCard(program, packet, review);
    const doctrines = deps.CaptainOrders.doctrineSummaries(program, patch?.captain ? undefined :
      ship.doctrineState ?? ship.captain?.doctrineState);
    if (doctrines.length) card.doctrines = doctrines;
    card.state = patch?.captain || patch?.briefing ? view.source.submitted ? "sealed" : "staged" : "installed";
    if (patch?.captain) card.installed = { preset: ship.captain?.program?.preset || null,
      tier: deps.CaptainOrders.programClass(ship.captain?.program, { installed: true,
        conversation: ship.officerRouting?.available?.conversation === true }).tier };
    card.runtimeProgram = "installed";
    const urgent = urgentTargetExclusions(view, packet.own, program);
    if (urgent.length) card.mustSee = urgent.some(r => !r.fallback) ? ctx.pick(urgentTargetWarning(view, urgent), ["code", "message", "correctiveCall"]) :
      { code: "URGENT_THREAT_FALLBACK_ARMED", message: `urgentThreatFallback appends ${urgent[0].contactId} after the explicit laser targets.` };
    card.owners = {};
    for (const m of ship.inventory || []) if (m.hp > 0 && ["shield", "sensor", "laser"].includes(m.type)) {
      const counts = card.owners[m.type] ||= {};
      const kind = m.missionOwners?.enabled?.kind || m.missionOwners?.strategy?.kind ||
        ship.systemOwners?.[m.type]?.enabled?.kind || "commander";
      counts[kind] = (counts[kind] || 0) + 1;
    }
    if (operational(ship, "laser") && (packet.contacts.some(c => c.kind === "bearing") ||
        ship.incomingBeams?.groups?.some(g => ctx.finite(g.bearing) && view.time >= g.lastAt && view.time - g.lastAt <= 30)) &&
        !packet.contacts.some(c => c.kind === "track" &&
          ctx.hasRangedPosition(c) && ctx.contactState(view, c) === "current")) {
      card.feasibility = { reason: "bearing-only-no-range", message: "Lasers need delivered range, not a bearing.",
        correctiveCall: { tool: "inspect", arguments: { kind: "ship", id: ship.id, facet: "resources" } },
        options: operational(ship, "sensor") ? "Compose range-the-shooter or cue an active narrow sensor; separated receivers can cross-fix." :
          "No live sensor: arrange delivered ranging support / separated receiver baselines, or withdraw." };
    }
    return card;
  }
function contactMotion(c) {
    const ranged = c.kind !== "bearing" && [c.x, c.y].every(ctx.finite);
    const moving = ranged && [c.vx, c.vy, c.epoch].every(ctx.finite);
    return { model: moving ? "constant-velocity-estimate" : ranged ? "reported-position" : "bearing-only",
      ...(moving ? { equation: "p(t)=[x,y]+[vx,vy]*(t-epoch)" } : {}),
      validUntil: null };
  }
function regionId(c) {
    if (!ctx.finite(c.x) || !ctx.finite(c.y) || c.kind === "bearing") return `layer-${c.layer ?? "unknown"}:bearings`;
    return `layer-${c.layer ?? "unknown"}:${Math.floor(c.x / 100000)}:${Math.floor(c.y / 100000)}`;
  }
function regions(view) {
    const bins = new Map();
    const nearOwnRange = view.rules.engagementRange ?? 2000;
    for (const c of view.contacts) {
      const id = regionId(c);
      if (!bins.has(id)) bins.set(id, { id, count: 0, ranged: 0, bearing: 0, nearOwnCount: 0,
        minRangeToOwn: null, newestAge: null });
      const bin = bins.get(id); bin.count++; bin[c.kind === "bearing" ? "bearing" : "ranged"]++;
      const state = ctx.contactState(view, c);
      bin[state] = (bin[state] || 0) + 1;
      if (state !== "current") continue;
      if (ctx.finite(ctx.measurementEpoch(c))) bin.newestAge = Math.min(bin.newestAge ?? Infinity, ctx.contactAge(view, c));
      if (c.kind !== "bearing" && [c.x, c.y].every(ctx.finite)) {
        const age = ctx.finite(c.epoch) && [c.vx, c.vy].every(ctx.finite) ? view.time - c.epoch : 0;
        const distances = view.own.filter(s => s.alive !== false && s.layer === c.layer && [s.x, s.y].every(ctx.finite))
          .map(s => Math.hypot(c.x + (c.vx || 0) * age - s.x, c.y + (c.vy || 0) * age - s.y));
        const distance = Math.min(Infinity, ...distances);
        if (ctx.finite(distance)) {
          bin.minRangeToOwn = Math.min(bin.minRangeToOwn ?? Infinity, distance);
          if (distance <= nearOwnRange) bin.nearOwnCount++;
        }
      }
    }
    return [...bins.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
function attentionKinds(ship, view) {
    const result = [];
    if (ship.flightProgress?.status === "failed" || ship.flightProgress?.failure) result.push("failed");
    if (captainAttention(ship, view) || officerFailing(ship, view)) result.push("officer");
    if (ship.captain?.flightRecovery) result.push("recovery");
    if (view && ctx.driftingOrder(view, ship)) result.push("idle-drift");
    if (view && ctx.captureAttention(view, ship).length) result.push("capture-stalled");
    if (view && (ship.fireControl?.targets.some(t => !t.pulsesEmitted && t.occlusion || t.firedEvidenceAge > ctx.staleFireSeconds) ||
      ctx.fireEvidenceWarnings(view, {}, [ship]).length)) result.push("fire-control");
    if (view && ctx.captureTimelines(view, ship).some(t => t.goal !== "extract-to-deny" && ["over-limit", "tight", "unknown"].includes(t.risk))) result.push("capture-risk");
    if (ship.cargoCount > 0 || ship.carryingRelic || ship.cargoModules?.length || ship.inventory?.some(m => m.cargo)) result.push("cargo");
    if (!ship.flight || ["complete", "failed"].includes(ship.flightProgress?.status) ||
        ["invalidated", "no-relic-found", "secured"].includes(ship.captureTarget?.status)) result.push("task-review");
    return result;
  }
function attentionRollup(ships, selected, flagsById) {
    const shown = new Set(selected.map(s => s.id)), totals = {}, omittedCounts = {}, omitted = [];
    for (const ship of ships) {
      const flags = flagsById.get(ship.id);
      for (const flag of flags) totals[flag] = (totals[flag] || 0) + 1;
      if (flags.length && !shown.has(ship.id)) {
        for (const flag of flags) omittedCounts[flag] = (omittedCounts[flag] || 0) + 1;
        omitted.push({ inspect: { kind: "ship", id: ship.id }, flags });
      }
    }
    return { totals, omittedCounts, omitted,
      meaning: "Review cues, not invalid holds. Boundary order acknowledgements remain required. Omitted exceptional hulls remain directly inspectable." };
  }
function compactMission(view, ship) {
    const m = ctx.mission(view, ship);
    const jam = ctx.jammingSummary(view, ship);
    const conditions = Object.fromEntries(Object.entries(m.prerequisites || {}).map(([k, v]) =>
      [k, v && typeof v === "object" ? [v.actual ?? null, v.max ?? v.required ?? null, v.met ?? null] : v]));
    const n = x => ctx.finite(x) ? Number(x.toPrecision(5)) : null;
    for (const v of Object.values(conditions)) if (Array.isArray(v)) { v[0] = n(v[0]); v[1] = n(v[1]); }
    return { id: m.id, layer: m.layer, ...(m.alive === false ? { alive: false } : {}), activeFlight: m.activeFlight, flightStatus: m.flightStatus,
      ...(m.legIndex !== undefined ? { legIndex: m.legIndex, ultimateGoal: m.ultimateGoal } : {}),
      hardware: Object.fromEntries(Object.entries(m.hardware).filter(([, count]) => count > 0)), cargo: [m.cargo.count, m.cargo.capacity],
      ...(Object.keys(conditions).length ? { prerequisites: conditions } : {}),
      ...(m.geometry?.comparable ? { range: n(m.geometry.range), rangeRate: n(m.geometry.rangeRate) } :
        m.geometry?.reason ? { geometry: m.geometry.reason } : {}),
      ...(m.operationReadiness?.stage ? { stage: m.operationReadiness.stage } : {}),
      ...(m.failure ? { failure: ctx.failureCue(m.failure) } : {}),
      ...(m.driveHeat ? { driveHeat: [n(m.driveHeat.peakHeat), n(m.driveHeat.nextMinuteRisk), m.driveHeat.burnedOut.length] } : {}),
      ...(m.officerAttention ? { officerAttention: ctx.failureCue(m.officerAttention) } : {}),
      ...(ship.flightRecovery || ship.captain?.flightRecovery ? { flightRecovery: ship.flightRecovery || ship.captain.flightRecovery } : {}),
      ...(ctx.driftingOrder(view, ship) ? { navigationWarning: ctx.driftingOrder(view, ship) } : {}),
      ...(m.moduleOperations ? { moduleOperations: m.moduleOperations.map(o => ({
        moduleId: o.moduleId, flight: o.flight, status: o.extraction?.status ?? "unknown",
        excavation: o.extraction?.excavation ?? 0, coupling: o.extraction?.coupling ?? 0,
        next: { kind: "modules", id: ship.id },
      })) } : {}),
      ...(m.captureTimelines?.length ? { captureTimelines: m.captureTimelines.map(t => ({
        ...ctx.pick(t, ["id", "goal", "targetId", "moduleId", "risk", "timeRemaining", "contestActive"]),
        stages: [n(t.travel), n(t.excavation), n(t.coupling), ...("escape" in t ? [n(t.escape)] : [])], total: n(t.total),
      })) } : {}),
      ...(m.captureAttention?.length ? { captureAttention: m.captureAttention.slice(0, 2),
        omittedCaptureAttention: Math.max(0, m.captureAttention.length - 2) } : {}),
      ...(m.fireControl ? { fireControl: { current: ctx.pick(m.fireControl.current, ["at", "status", "blocker"]),
        history: ctx.pick(m.fireControl.history, ["startTime", "endTime"]),
        standing: m.fireControl.standing.slice(0, 2).map(i =>
        ctx.pick(i, ["targetId", "targetIds", "enabled", "firePolicy", "maxEvidenceAge"])),
        targets: m.fireControl.targets.map(t => {
          const withheld = ctx.rejectionSummary(t.withheld, 2);
          return { ...ctx.pick(t, ["contactId", "pulsesEmitted", "firePolicy",
            "evidenceAge", "currentEvidence", "uncertaintyRadiusKm", "reach", "blocker", "alerts", "allEvaluationsRejected"]),
          withheld: withheld.top.map(r => [r.reason, r.count]),
          ...(withheld.omittedReasons ? { otherWithheldEvaluations: withheld.omittedEvaluations } : {}) };
        }),
        rejections: m.fireControl.rejections,
        warnings: m.fireControl.warnings.map(w => ctx.pick(w, ["code", "contactId", "evidenceAge", "message", "alternatives", "compatibility", "compatibleFraction"])),
        omittedTargets: m.fireControl.omittedTargets, omittedWarnings: m.fireControl.omittedWarnings,
        omittedStanding: Math.max(0, m.fireControl.standing.length - 2), details: m.fireControl.details } } : {}),
      ...(jam ? { jamming: { configured: jam.configured, onNow: jam.onNow,
        groups: jam.groups.map(g => ctx.pick(g, ["count", "effect", "targetId", "heading", "width", "schedule", "owner", "nextOnAt", "noise", "noiseReference"])),
        projectedNoise: jam.projectedNoise, omittedGroups: jam.omittedGroups, inspect: jam.inspect } } : {}),
      ...(m.hasWatch ? { hasWatch: true } : {}) };
  }
function situationSummary(value, maxBytes = 4096) {
    const watchReviews = value.decisionBrief?.watchReviews || value.watchReviews;
    const fitWatchReviews = summary => {
      if (!watchReviews?.length) return summary;
      const owner = summary.decisionBrief || summary;
      const rows = owner.watchReviews = [];
      for (const row of watchReviews) {
        rows.push(row);
        if (ctx.bytes(summary) <= maxBytes - 64) continue;
        rows.pop();
        break;
      }
      if (!rows.length) delete owner.watchReviews;
      return summary;
    };
    if (value.decisionBrief?.watchReviews?.length) {
      const { watchReviews: _, ...decisionBrief } = value.decisionBrief;
      value = { ...value, decisionBrief };
    }
    const hulls = value.ownHulls || value.orderStatus;
    const hullKey = value.ownHulls ? "ownHulls" : "orderStatus", rowsKey = value.ownHulls ? "hullRows" : "orderRows";
    if (!hulls) {
      const summary = { ...ctx.pick(value, ["snapshotId", "sameAsTurnPrompt", "phase", "turn", "epoch", "mustSee", "activeStrikeReview", "squadrons", "exceptions", "lossesSinceBoundary",
        "result", "acceptedReceipt", "orderCoverage", "draft", "rejected", "captainCoverage", "decisionBrief", "submission", "decisionLifecycle", "wakes", "mobileCargo"]),
        ...(value.combat ? { combat: ctx.pick(value.combat, ["ownPulsesEmitted", "fireStatus", "engagement", "ownHpLost", "ownModulesDestroyed"]) } : {}),
        ...(value.notices ? { notices: { ...ctx.pick(value.notices, ["transitionFailure", "urgent", "idleOutbound", "driftingOrders", "beamLanes", "doctrineErrors"]),
          ...ctx.pick(value.notices, ["captainCoverage"]),
          ...(value.notices.officerAttention?.total ? { officerAttention: value.notices.officerAttention.rows.slice(0, 3)
            .map(row => ctx.pick(row, ["shipId", "error", "status", "count"])) } : {}),
          ...(value.notices.noEffectiveOrders?.count ? { noEffectiveOrders:
            ctx.pick(value.notices.noEffectiveOrders, ["count", "shipIds", "omitted", "captainFailures", "recovery"]) } : {}) } } : {}),
        ...(value.ownHulls ? { ownHulls: { ...value.ownHulls, rows: [...value.ownHulls.rows] } } : {}) };
      while (summary.ownHulls?.rows.length > 1 && ctx.bytes(summary) > maxBytes - 512) {
        summary.ownHulls.rows.pop(); summary.ownHulls.omitted++;
      }
      return fitWatchReviews(summary);
    }
    const summary = { ...ctx.pick(value, ["result", "acceptedReceipt", "warning", "decisionBrief", "activeStrikeReview", "squadrons", "lossesSinceBoundary", "sensorCues", "snapshotId", "phase", "epoch", "turn", "commit", "captainCoverage", "outcome", "score", "submission", "decisionLifecycle", "wakes", "mobileCargo"]),
      ...(value.schema === "commander-decision/1" ? { window: value.window,
        changes: { ...ctx.pick(value.changes, ["status", "sinceEpoch", "reason", "damage"]), details: { path: ["changes"] } },
        combat: ctx.pick(value.combat, ["ownPulsesEmitted", "fireStatus", "engagement", "ownHpLost", "ownModulesDestroyed"]),
        notices: { ...ctx.pick(value.notices, ["transitionFailure", "urgent", "idleOutbound", "driftingOrders", "beamLanes", "doctrineErrors"]),
          ...(value.notices.noEffectiveOrders?.count ? { noEffectiveOrders: ctx.pick(value.notices.noEffectiveOrders, ["count", "shipIds", "omitted", "captainFailures", "recovery"]) } : {}),
          ...(value.notices.friendlyOcclusion?.count ? { friendlyOcclusion: { count: value.notices.friendlyOcclusion.count,
            pairs: value.notices.friendlyOcclusion.rows.slice(0, 3).map(row => [row.shooterId, row.blockerId, row.contactId]),
            reflex: value.notices.friendlyOcclusion.reflex } } : {}),
          ...(value.notices.surfaceOverrides?.count ? { surfaceOverrides: value.notices.surfaceOverrides.rows.slice(0, 3)
            .map(row => ({ ...ctx.pick(row, ["shipId", "bodyId", "at", "reason", "recovery"]), ...(row.overrode ? { overrode: row.overrode } : {}) })) } : {}),
          ...(value.notices.flightFailures?.total ? { failedFlightCount: value.notices.flightFailures.total } : {}),
          ...(value.notices.officerAttention?.total ? { officerAttentionCount: value.notices.officerAttention.total,
            officerAttention: value.notices.officerAttention.rows.slice(0, 3)
            .map(row => ctx.pick(row, ["shipId", "error", "status", "count"])) } : {}),
          ...((value.notices.fireWarnings?.length || value.notices.omittedFireWarnings) ?
            { fireWarningCount: (value.notices.fireWarnings?.length || 0) + (value.notices.omittedFireWarnings || 0) } : {}) },
        contacts: { ...ctx.pick(value.contacts, ["receiverHypotheses", "fleetReports", "current", "aging", "stale", "freshNearOwn", "freshRangedAssociated",
          "total", "omitted", "currentWindowSeconds", "staleAfterSeconds", "meaning", "inspect", "history"]),
          rows: (value.contacts?.rows || []).slice(0, 1).map(row => ctx.pick(row, ["id", "kind", "status", "measurementEpoch", "evidenceAge", "inspect"])),
          omitted: (value.contacts?.total || 0) - Math.min(1, value.contacts?.rows?.length || 0) } } : {}),
      [hullKey]: { ...hulls, rows: [] },
      details: { tool: "read_context_result", path: [],
        [rowsKey]: { path: [hullKey, "rows"], offset: 0, limit: 12 },
        meaning: "Use the enclosing resultId for lossless details and any omitted rows." } };
    if (value.notices?.captainCoverage) {
      const advice = value.notices.captainCoverage;
      (summary.notices ||= {}).captainCoverage = { mustSee: true, rows: advice.rows.map(r =>
        ctx.pick(r, ["shipId", "code", "eligible", "prepared", "unavailable", "omitted", "inspect"])), omitted: advice.omitted };
    }
    const size = () => typeof Buffer !== "undefined" ? Buffer.byteLength(JSON.stringify(summary)) :
      new TextEncoder().encode(JSON.stringify(summary)).length;
    if (summary.mobileCargo?.tracks?.length && size() > maxBytes - 1200) {
      const cargo = summary.mobileCargo;
      summary.mobileCargo = { ...ctx.pick(cargo, ["rawEpoch", "total", "inspect"]),
        tracks: [ctx.pick(cargo.tracks[0], ["id", "change", "fitEpoch", "fitAgeSeconds", "stale", "projectedSigmaKm", "conditionalCV"])],
        omitted: cargo.total - 1 };
    }
    // Advisory awareness warnings yield first: keep their must-see line, page their recovery.
    const advisory = Object.keys(ctx.advisoryRecovery);
    if (summary.decisionBrief && size() > maxBytes - 1200) {
      const brief = summary.decisionBrief = { ...summary.decisionBrief };
      for (const [index, w] of [brief.mustSee, ...(brief.alsoMustSee || [])].entries()) {
        if (!advisory.includes(w?.code)) continue;
        const compact = { code: w.code, blocking: false,
          ...(["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW"].includes(w.code) ?
            ctx.pick(w, ["count", "shipIds", "omitted"]) : { message: w.message }),
          details: { path: ["decisionBrief", index === 0 ? "mustSee" : "alsoMustSee", ...(index ? [index - 1] : [])] } };
        if (index === 0) brief.mustSee = compact; else (brief.alsoMustSee = [...brief.alsoMustSee])[index - 1] = compact;
      }
    }
    if (summary.decisionBrief && size() > maxBytes - 1200) {
      const brief = summary.decisionBrief;
      const threats = brief.threats;
      summary.decisionBrief = { ...(brief.mustSee ? { mustSee: brief.mustSee } : {}), ...(brief.alsoMustSee ? { alsoMustSee: brief.alsoMustSee } : {}),
        ...(brief.interventions ? { interventions: brief.interventions } : {}),
        ...(brief.activeStrikeReview ? { activeStrikeReview: brief.activeStrikeReview } : {}),
        ...(brief.sealReview ? { sealReview: compactSealReview(brief.sealReview) } : {}),
        ...(brief.objectiveClock ? { objectiveClock: { ...ctx.pick(brief.objectiveClock, ["level", "line", "publicWork"]),
          ...(brief.objectiveClock.opposingDenialEligibility ? { opposingDenialEligibility: brief.objectiveClock.opposingDenialEligibility } : {}),
          ...(brief.objectiveClock.captureEligibility ? { captureEligibility: ctx.pick(brief.objectiveClock.captureEligibility,
            ["captureHulls", "earliestEstimatedAt", "gapSeconds", "status", "estimateKind"]) } : {}) } } : {}), own: brief.own,
        ...(threats ? { threats: { ranged: threats.ranged,
          unranged: ctx.pick(threats.unranged, ["rangeStatus", "count", "freshestAgeSeconds", "receivers", "kinds"]),
          ...(threats.timeToThreat ? { timeToThreat: threats.timeToThreat } : {}) } } : {}),
        ...(brief.idleHulls ? { idleHulls: { count: brief.idleHulls.count } } : {}),
        // The objective clock line carries the securing forecast; exact securing detail stays behind the details path.
        objective: { ...ctx.pick(brief.objective, brief.objectiveClock ? ["role"] : ["role", "securing"]), sites: { total: brief.objective.sites.total },
          ...(brief.objective.carrierRace ? { carrierRace: brief.objective.carrierRace.slice(0, 1),
            ...(brief.objective.carrierRace.length > 1 ? { omittedCarriers: brief.objective.carrierRace.length - 1 } : {}) } : {}) },
        weapons: { ownFire: brief.weapons.ownFire, ownPulsesEmitted: brief.weapons.ownPulsesEmitted, currentBlockers: { total: brief.weapons.currentBlockers?.total || 0 },
          ...(brief.weapons.acquisition ? { acquisition: { hulls: brief.weapons.acquisition.hulls,
            first: brief.weapons.acquisition.rows[0].inspect } } : {}) },
        missionsNeedingReview: { total: brief.missionsNeedingReview?.total || 0 },
        ...(brief.payloads ? { payloads: ctx.pick(brief.payloads, ["total", "notInStrike"]) } : {}),
        details: { tool: "read_context_result", path: ["decisionBrief"], meaning: "Exact recovery calls and omitted rows." } };
      delete summary[hullKey].meaning;
      if (summary.window?.deferred) {
        summary.window.omittedDeferred = (summary.window.omittedDeferred || 0) + summary.window.deferred.length;
        summary.window.deferred = [];
        summary.details.window = { path: ["window"], meaning: "Exact delivered causes and deferred incident epochs." };
      }
    }
    // Must-see escalations outrank reference prose: drop examples and legends (kept behind details paths) before must-see state.
    if (summary.decisionBrief && size() > maxBytes - 1200) {
      if (summary.captainCoverage?.reflexExample) {
        const { reflexExample, ...coverage } = summary.captainCoverage;
        summary.captainCoverage = coverage;
        summary.details.captainCoverage = { path: ["captainCoverage"] };
      }
      if (summary.contacts?.meaning) delete summary.contacts.meaning;
    }
    if (summary.decisionBrief && size() > maxBytes - 600 && summary.notices?.noEffectiveOrders?.recovery) {
      summary.notices.noEffectiveOrders = { ...ctx.pick(summary.notices.noEffectiveOrders,
        ["count", "shipIds", "omitted", "captainFailures"]), inspect: { kind: "board", facet: "full" } };
    }
    if (summary.decisionBrief && size() > maxBytes - 600) {
      const brief = summary.decisionBrief;
      if (brief.sealReview?.objective) delete brief.sealReview.objective;
      if (brief.sealReview?.payloadHypotheses) delete brief.sealReview.payloadHypotheses.detail;
      if (brief.threats?.timeToThreat) brief.threats.timeToThreat = ctx.pick(brief.threats.timeToThreat,
        ["status", "reason", "geometrySupport", "shipId", "contactId", "receiverId", "cpaInSeconds", "cpaKm",
          "evidenceAgeSeconds", "positionSigmaKm"]);
      if (summary.combat) {
        const old = summary.combat;
        summary.combat = { ...ctx.pick(old, ["ownPulsesEmitted", "ownHpLost", "ownModulesDestroyed", "fireStatus"]),
          omittedFields: Object.keys(old).filter(k => !["ownPulsesEmitted", "ownHpLost", "ownModulesDestroyed", "fireStatus"].includes(k)).length };
        summary.details.combat = { path: ["combat"] };
      }
      if (summary.contacts) summary.contacts = { ...ctx.pick(summary.contacts,
        ["receiverHypotheses", "fleetReports", "current", "aging", "stale", "freshNearOwn", "freshRangedAssociated", "total", "inspect"]),
        omitted: summary.contacts.total };
      if (summary.window) {
        const old = summary.window;
        const keep = ["requestedDuration", "agreedDuration", "actualDuration", "startTime", "endTime", "interrupted", "reason",
          ...fixedWakeFields, ...earlyWindowFields];
        summary.window = { ...ctx.pick(old, keep), omittedFields: Object.keys(old).filter(k => !keep.includes(k)).length };
        summary.details.window = { path: ["window"] };
      }
      if (summary.changes?.damage) summary.changes.damage = ctx.pick(summary.changes.damage,
        ["hpLost", "modulesDestroyed", "destroyedShips"]);
    }
    if (summary.decisionBrief && size() > maxBytes - 300) {
      const brief = summary.decisionBrief;
      if (brief.sealReview) delete brief.sealReview.execution;
      for (const [index, warning] of [brief.mustSee, ...(brief.alsoMustSee || [])].entries()) {
        if (!warning) continue;
        const original = warning;
        const compact = { ...ctx.pick(original, ["code", "blocking", "count", "message", "bodyId", "shipId", "draftId", "objectiveSlackSeconds", "evidenceScope"]),
          ...(original.code === "SENSING_STAGNATION" ? ctx.pick(original.rows[0], ["shipId", "contactId", "windows", "inspect"]) : {}),
          ...(original.recovery ? { recovery: String(original.recovery).slice(0, 160) } : {}) };
        if (Object.keys(original).some(k => !Object.hasOwn(compact, k)) || compact.recovery !== original.recovery) {
          compact.omittedFields = Object.keys(original).filter(k => !Object.hasOwn(compact, k)).length;
          compact.details = { path: ["decisionBrief", index === 0 ? "mustSee" : "alsoMustSee", ...(index ? [index - 1] : [])] };
        }
        if (index === 0) brief.mustSee = compact; else brief.alsoMustSee[index - 1] = compact;
      }
    }
    for (const row of hulls.rows) {
      summary[hullKey].rows.push(row);
      summary[hullKey].omitted = hulls.total - summary[hullKey].rows.length;
      if (size() > maxBytes - 1200) { summary[hullKey].rows.pop(); break; }
    }
    summary[hullKey].omitted = hulls.total - summary[hullKey].rows.length;
    if (!summary[hullKey].rows.length) delete summary[hullKey].sharedByRows;
    if (hullKey === "orderStatus") summary[hullKey].omittedIdle = hulls.rows.slice(summary[hullKey].rows.length)
      .filter(row => ["idle", "no-order"].includes(row[1])).length;
    summary.details[rowsKey].offset = summary[hullKey].rows.length;
    if (size() > maxBytes - 64) delete summary.details.meaning;
    if (summary.contacts && !summary.contacts.rows && value.contacts?.rows.length) {
      const previous = summary.contacts;
      summary.contacts = { ...previous, rows: value.contacts.rows.slice(0, 1)
        .map(row => ctx.pick(row, ["id", "kind", "status", "measurementEpoch", "evidenceAge", "inspect"])),
        omitted: value.contacts.total - 1 };
      if (size() > maxBytes - 64) summary.contacts = previous;
    }
    return fitWatchReviews(summary);
  }
const r1 = n => ctx.finite(n) ? Math.round(n * 10) / 10 : null;
function compactNumbers(value) {
    if (!value || typeof value !== "object") return value;
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "number" && Number.isFinite(v) && !Number.isInteger(v)) value[k] = Math.round(v * 1000) / 1000;
      else compactNumbers(v);
    }
    return value;
  }
const operational = (ship, type) => ship.inventory?.some(m => m.type === type && m.hp > 0 && !m.payloadId);
function lostStrikePropulsion(ship) {
    if (ship.alive === false || !operational(ship, "warhead")) return false;
    const drives = ship.inventory.filter(m => m.type === "drive" && !m.payloadId);
    return drives.length > 0 && drives.every(m => ctx.finite(m.hp) && m.hp <= 0);
  }
function unrangedEvidence(view) {
    const groups = ctx.fleetPicture(view).rows.filter(g => g.representative.kind === "bearing" && ["current", "aging"].includes(g.status));
    const fired = g => g.members.some(c => c.channel === "incident-beam");
    const bands = c => Object.entries(c.bands || {}).filter(([, b]) => ["present", "weak"].includes(b?.state))
      .map(([band, b]) => b.state === "present" ? band : `${band}?`);
    const ranked = groups.slice().sort((a, b) => Number(fired(b)) - Number(fired(a)) ||
      (a.evidenceAge ?? Infinity) - (b.evidenceAge ?? Infinity) || a.id.localeCompare(b.id));
    const activeSensor = groups.filter(g => g.members.some(c => ["present", "weak"].includes(c.bands?.sensor?.state))).length;
    return { count: groups.length, ...(groups.length ? { rangeStatus: "bearing-only-no-range" } : {}),
      freshestAgeSeconds: groups.length ? r1(Math.min(...groups.map(g => g.evidenceAge ?? Infinity))) : null,
      receivers: [...new Set(groups.flatMap(g => g.receivers))].length,
      kinds: { passiveEmission: groups.filter(g => !fired(g)).length, receivedDirectedEnergy: groups.filter(fired).length,
        activeSensorBand: activeSensor },
      rows: ranked.slice(0, 2).map(g => {
        const c = g.representative, bearing = c.bearing ?? c.angle, crossFix = ctx.projectedCrossFix(c);
        const receiverId = c.ownerId ?? c.receiverId ?? null;
        const bearingObserverId = c.measurement?.originReceiverId ?? c.sensorSourceId ??
          c.measurement?.sourceId ?? c.sourceId ?? c.origin?.observerId ?? receiverId;
        return { id: g.id, receiverId, contactId: c.id, layer: c.layer ?? 0,
          ...ctx.bearingSiteCue(view, c),
          ...(bearingObserverId !== receiverId ? { bearingObserverId } : {}),
          bearing: ctx.finite(bearing) ? Math.round(bearing * 1000) / 1000 : null,
          sigma: ctx.finite(c.bearingSigma) ? Math.round(c.bearingSigma * 1000) / 1000 : null,
          ageSeconds: r1(g.evidenceAge), status: g.status,
          evidence: fired(g) ? "received-directed-energy (source unauthenticated)" : "passive-emission",
          ...(bands(c).length ? { bands: bands(c) } : {}), ...(crossFix ? { crossFix: crossFix.status ?? true } : {}) };
      }), omitted: Math.max(0, groups.length - 2) };
  }
function underFireWithoutRange(view, damage = ownDamageSummary(view)) {
    if (!damage.window) return null;
    const start = damage.window[0], end = Math.min(view.time, damage.window[1]);
    const ships = new Map(view.own.map(s => [s.id, s])), ranged = new Set();
    for (const c of view.contacts) {
      const ownerId = c.ownerId ?? c.receiverId, owner = ships.get(ownerId), at = ctx.measurementEpoch(c);
      if (owner && (owner.layer ?? 0) === (c.layer ?? 0) && c.kind === "track" && ctx.hasRangedPosition(c) &&
          ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time && !c.mergedInto && !c.supersededBy &&
          ctx.finite(at) && at <= view.time && view.time - at <= 10) ranged.add(ownerId);
    }
    const hasRange = id => {
      const ship = ships.get(id);
      return ranged.has(ship?.contactPictureOwnerId ?? id);
    };
    const beams = view.own.flatMap(s => (s.incomingBeams?.groups || []).filter(g =>
      !hasRange(s.id) && ctx.finite(g.bearing) && g.lastAt > start && g.lastAt <= end).map(g => ({ shipId: s.id, ...g })));
    const records = ctx.eventRecords(view).map(r => r.event).filter(e => (e.at ?? e.time) > start && (e.at ?? e.time) <= end);
    for (const e of records) if (e.type === "combat-light-received" && ships.has(e.shipId) && !hasRange(e.shipId)) beams.push({ shipId: e.shipId,
      bearing: e.incidenceBearing, lastAt: e.at ?? e.time });
    // Losses whose delivered own receipts identify a surface impact or drive burnout are not evidence of fire.
    const blastLosses = damage.ships.filter(r => r.causes.includes("blast"));
    if (blastLosses.length && !beams.length) {
      const noRange = blastLosses.filter(row => !hasRange(row.shipId));
      const ids = rows => rows.slice(0, 4).map(r => r.shipId).join(", ");
      const last = records.findLast(e => e.cause === "blast" && blastLosses.some(row => row.shipId === (e.shipId ?? e.ownBodyId)));
      const lastBlast = ctx.eventTimeLabel(view, last?.at ?? last?.time);
      return { code: noRange.length ? "OWN_BLAST_LOSS_WITHOUT_RANGE" : "OWN_BLAST_LOSS", blocking: false,
        message: `Own blast losses: ${ids(blastLosses)}${lastBlast ? `; latest receipt at ${lastBlast}` : ""}.` +
          (noRange.length ? ` No current receiver-local range: ${ids(noRange)}.` : ""),
        correctiveCall: { tool: "inspect", arguments: { kind: "events", facet: "full", since: start, until: end } } };
    }
    const nonFire = new Set(damage.ships.filter(r => /^Delivered own/.test(r.source || "") &&
      !r.causes.includes("laser")).map(r => r.shipId));
    const unexplained = damage.destroyedShips.filter(id => !nonFire.has(id) && !hasRange(id));
    if (!beams.length && !(unexplained.length && unrangedEvidence(view).count)) return null;
    beams.sort((a, b) => b.lastAt - a.lastAt);
    const b = beams[0], receiverId = b?.shipId ?? unexplained[0];
    const receiver = view.own.find(s => s.id === receiverId && s.alive !== false);
    const nearRange = view.rules.engagementRange ?? 2000;
    const isolated = b && receiver && [receiver.x, receiver.y].every(ctx.finite) && !view.own.some(s =>
      s.id !== receiver.id && s.alive !== false && (!s.inventory || s.inventory.some(m => m.hp > 0)) &&
      (s.layer ?? 0) === (receiver.layer ?? 0) && Math.hypot(s.x - receiver.x, s.y - receiver.y) <= nearRange);
    const lossAt = !b ? damage.ships.find(r => r.shipId === receiverId)?.lastAt : null;
    const at = b?.lastAt ?? lossAt, when = ctx.eventTimeLabel(view, at);
    const pulses = view.source.turnReport?.counts?.["combat-fire"] ?? 0;
    return { code: "UNDER_FIRE_WITHOUT_RANGE", blocking: false,
      message: `${receiverId}: ${b ? "received fire" : "unexplained own loss"}${when ? ` at ${when}` : " in the last window"}; no same-layer ranged track ≤10 s old at this boundary. ` +
        `Window: ${damage.destroyedShips.length} own hulls lost, ${damage.affectedShips - damage.destroyedShips.length} damaged` +
        (pulses ? `, ${pulses} own laser pulses.` : ".") +
        (nonFire.size ? ` Own losses also have non-fire receipts: ${[...nonFire].slice(0, 4).join(", ")}.` : "") +
        (isolated ? ` No friendly hull within ${nearRange} local km of ${receiver.id}; opposing strength unknown.` : ""),
      receiverId, ...(b ? { receivedAt: b.lastAt } : when ? { lossAt } : {}),
      ...(when ? { ageSeconds: view.time - at } : {}),
      ...(ctx.finite(b?.bearing) ? { receivedBearing: Math.round(b.bearing * 1000) / 1000 } : {}),
      inspect: b ? { kind: "contact", facet: "picture", shipId: receiverId } :
        { kind: "events", facet: "full", shipId: receiverId, since: start } };
  }
function laserListWarning(view) {
    const gates = view.own.filter(s => s.alive !== false).map(s => ctx.fireGateView(view, s)).filter(g => g?.unlisted?.allListedIneligible);
    if (!gates.length) return null;
    const top = gates[0], u = top.unlisted;
    return { code: "LASER_LIST_EXCLUDES_ELIGIBLE", blocking: false,
      message: `${top.shipId}: all ${u.listedTotal} listed laser target${u.listedTotal > 1 ? "s are" : " is"} ineligible (${u.listedStatus.map(r => `${r.id} ${r.reason ?? r.status}`).join(", ")}); ` +
        `unlisted delivered track${u.eligible.length + u.omitted > 1 ? "s" : ""} ${u.eligible.map(r => `${r.localId} (${r.ageSeconds}s, σ${r.sigmaKm}km)`).join(", ")} qualify now; track mode fires only at listed targets.`,
      rows: gates.slice(0, 3).map(g => ({ shipId: g.shipId, listed: g.unlisted.listedStatus.map(r => r.id), qualifyingUnlisted: g.unlisted.eligible.map(r => r.localId) })),
      ...(gates.length > 3 ? { omitted: gates.length - 3 } : {}),
      correctiveCall: u.correctiveCall,
      options: `Append them to targetIds (correctiveCall); or draft_edit patch ${JSON.stringify(u.autoAlternative)} for auto; or keep the list. Conditional forecast, not a shot.` };
  }
function strikeFuseWarning(view) {
    const rows = view.own.filter(s => s.alive !== false && ctx.active(s).mode === "strike" && s.interceptPlan?.execution &&
      !s.interceptPlan.execution.terminalReason && s.interceptPlan.fuseMode === "closest-approach").flatMap(s => {
      const flight = ctx.active(s), pass = ctx.passOf(s.interceptPlan.execution, view.rules.blastRadius ?? 12);
      return pass?.fuseQuality?.quality === "poor" && flight.fuseMaxSigma === undefined ? [{ ship: s, flight, pass }] : [];
    });
    if (!rows.length) return null;
    const { ship, flight, pass } = rows[0], q = pass.fuseQuality, gate = 2 * q.blastRadiusKm;
    const age = pass.trackAgeSeconds, limit = flight.fuseMaxAge;
    const ageNote = limit === undefined ? "No optional predictive age or sigma gate is configured." :
      `The ${limit}s original-measurement age gate ${ctx.finite(age) && age >= 0 && age <= limit ? "passes on this evidence only" : "withholds predictive triggering on this evidence"}; no sigma gate is configured.`;
    const canEdit = view.source.phase === "planning" && !view.source.submitted && ship.editable !== false;
    const sequence = ship.flight.mode === "sequence";
    const authored = ({ startedAt, fromLayer, _formation, _group, ...order }) => order;
    const withGate = leg => ({ ...authored(leg), fuseMaxSigma: gate });
    const replacement = canEdit && (sequence ? { mode: "sequence", legs: ship.flight.legs.map((leg, i) =>
      i === (ship.flightProgress?.index ?? 0) ? withGate(leg) : authored(leg)) } : withGate(flight));
    return { code: "STRIKE_FUSE_UNCERTAIN", blocking: false,
      message: `${ship.id} strike on ${flight.contactId || flight.cargoId}: own target σ ${q.sigmaKm} km vs ${q.blastRadiusKm} km blast (track ${q.trackAgeSeconds ?? "?"} s old); ` +
        `Modeled effect chance if a blast occurred at that pass: ${q.effectProbabilityEstimate} (own covariance, not a trigger or hit). ${ageNote} ` +
        `Predictive detonation requires arming and a qualifying pass at execution and a live non-allied hull in physical fuse range. Armed physical contact/proximity is not blocked by predictive age or sigma gates.`,
      rows: rows.slice(0, 3).map(r => ({ shipId: r.ship.id, sigmaKm: r.pass.fuseQuality.sigmaKm, effectProbabilityEstimate: r.pass.fuseQuality.effectProbabilityEstimate,
        estimatedClosestApproachAt: r.pass.estimatedClosestApproachAt })), ...(rows.length > 3 ? { omitted: rows.length - 3 } : {}),
      inspect: { kind: "flight", id: ship.id, facet: "full" },
      ...(replacement ? { correctiveCall: { tool: "draft_edit",
        arguments: { snapshotId: ctx.snapshot(view), shipId: ship.id, patch: { flight: replacement } } } } : {}),
      options: `Refresh own ranging or delay the strike. fuseMaxSigma:${gate} adds a predictive sigma gate only.` +
        (replacement ? ` The correctiveCall drafts a replacement${sequence ? " of the entire sequence, which restarts at leg 1 if sealed" : " strike"}; preview and validate before sealing. Replacement disarms; the new strike must arm again.` : "") };
  }
const strikeExecutionTypes = new Set(["warhead-armed", "combat-blast", "warhead-fuse-miss"]);
const isStrikeExecutionReceipt = type => strikeExecutionTypes.has(type);
const strikeReceiptFields = {
    "flight-plan-failed": ["code", "legIndex", "terminalReason"], "combat-kill": ["cause"],
    "combat-module-destroyed": ["moduleId", "moduleType"], "drive-burnout": ["moduleId"], "surface-impact": ["bodyId"],
  };
const strikeReceiptMeaning = "Arming contactId is the receiver-local designation at arming, not a detonation track. " +
    "A blast confirms own detonation, not the trigger, fuse type, target or opposing damage. Missing records do not establish absence.";
const armingEvidenceMeaning = " Arming evidence is the local estimate used for the terminal latch, not fuse trigger evidence.";
const acceptedStrikeReceipts = new WeakMap();
const strikeReceiptAt = e => isStrikeExecutionReceipt(e.type) ? e.at : e.at ?? e.time;
function strikeReceiptIndex(source, view) {
    if (view && acceptedStrikeReceipts.has(view)) return acceptedStrikeReceipts.get(view);
    const report = source.turnReport, { startTime, endTime } = report || {};
    if (!Array.isArray(report?.notices) || !ctx.finite(startTime) || !ctx.finite(endTime) ||
        startTime > endTime || endTime !== source.time || !["planning", "complete"].includes(source.phase) ||
        !["a", "b"].includes(source.side) || !Array.isArray(source.own)) return null;
    const ownIds = new Set(source.own.map(ship => ship?.id)), byHull = new Map();
    for (const e of report.notices) {
      if (e?.side !== source.side || e.truthOnly || typeof e.shipId !== "string" || !ownIds.has(e.shipId)) continue;
      if (!isStrikeExecutionReceipt(e.type) && (!view || !Object.hasOwn(strikeReceiptFields, e.type))) continue;
      const at = strikeReceiptAt(e);
      if (!ctx.finite(at) || at < startTime || at > endTime) continue;
      let latest = byHull.get(e.shipId);
      if (!latest) byHull.set(e.shipId, latest = new Map());
      const previous = latest.get(e.type);
      if (!previous || at >= strikeReceiptAt(previous)) latest.set(e.type, e);
    }
    const index = { byHull, window: [startTime, endTime],
      reportNoticesOmitted: Number.isSafeInteger(report.omittedNotices) ? report.omittedNotices : null };
    if (view) acceptedStrikeReceipts.set(view, index);
    return index;
  }
function projectStrikeReceipts(latest, strikeOnly = false) {
    const events = [];
    for (const e of latest?.values() || []) {
      const strike = isStrikeExecutionReceipt(e.type);
      if (strikeOnly && !strike) continue;
      const evidence = e.type === "warhead-armed" && e.mode === "terminal" ? e.armingEvidence : null;
      const { localContactId, observedAt, rangeKm, rangeLimitKm } = evidence || {};
      events.push({ type: e.type, at: strikeReceiptAt(e),
        ...(e.type === "warhead-armed" ? {
          ...(["immediate", "terminal"].includes(e.mode) ? { mode: e.mode } : {}),
          ...(typeof e.contactId === "string" ? { contactId: e.contactId } : {}),
          ...(typeof localContactId === "string" && localContactId.length > 0 && localContactId.length <= 128 &&
            ctx.finite(observedAt) && observedAt <= e.at && ctx.finite(rangeKm) && rangeKm >= 0 &&
            ctx.finite(rangeLimitKm) && rangeLimitKm > 0 && rangeKm <= rangeLimitKm ?
            { armingEvidence: { localContactId, observedAt, rangeKm, rangeLimitKm } } : {}),
        } : strike ? {} : ctx.pick(e, strikeReceiptFields[e.type])) });
    }
    return events.sort((a, b) => a.at - b.at);
  }
function ownStrikeExecution(source, view) {
    const index = strikeReceiptIndex(source, view);
    const rows = [];
    for (const [shipId, latest] of index?.byHull || []) {
      const events = projectStrikeReceipts(latest, true);
      if (events.length) rows.push({ shipId, events });
    }
    rows.sort((a, b) => Number(b.events.some(e => e.type !== "warhead-armed")) -
      Number(a.events.some(e => e.type !== "warhead-armed")) || b.events.at(-1).at - a.events.at(-1).at);
    const shown = rows.slice(0, 3);
    const evidenceMeaning = shown.some(r => r.events.some(e => e.armingEvidence)) ? armingEvidenceMeaning : "";
    return { status: rows.length ? "recorded" : index ? "no-record" : "unavailable",
      ...(index ? { window: index.window.slice(), reportNoticesOmitted: index.reportNoticesOmitted } : {}),
      rows: shown, omittedHulls: Math.max(0, rows.length - 3), fuseEvidence: "unavailable",
      meaning: `Last accepted window; latest retained receipt per type for each own hull shown. Not tied to any current flight leg. ${strikeReceiptMeaning}${evidenceMeaning}` };
  }
function strikeExecutionReceipts(view, ship) {
    const index = strikeReceiptIndex(view.source, view), report = view.source.turnReport;
    const meaning = `Last accepted window, this hull only; latest retained receipt per type. Not tied to any current flight leg. ${strikeReceiptMeaning}`;
    if (!index) return { status: "unavailable", events: [], fuseEvidence: "unavailable", meaning };
    const [startTime, endTime] = index.window, planChanges = new Map();
    const collectPlanChange = e => {
      if (e.type !== "strike-plan-status" || !["commander-abort", "flight-superseded"].includes(e.reason)) return;
      const at = e.at ?? e.time;
      if (e.shipId !== ship.id || e.side !== view.source.side || e.truthOnly || !ctx.finite(at) || at < startTime || at > endTime) return;
      const key = JSON.stringify([at, e.instanceId, e.slotKey, e.reason]);
      planChanges.set(key, { type: e.type, at, ...ctx.pick(e, ["instanceId", "slotKey", "status", "reason"]) });
    };
    for (const e of report.notices) collectPlanChange(e);
    // Command application can precede the turn report opening at the same boundary.
    for (const e of view.events) collectPlanChange(e);
    const events = projectStrikeReceipts(index.byHull.get(ship.id));
    const counts = ctx.pick(report.ships?.[ship.id]?.counts, [...strikeExecutionTypes, ...Object.keys(strikeReceiptFields)]);
    const omitted = report.ships ? Math.max(0, Object.values(counts).reduce((a, b) => a + b, 0) - events.length) : null;
    const changes = [...planChanges.values()].sort((a, b) => a.at - b.at).slice(-2);
    return { status: events.length || changes.length ? "recorded" : omitted > 0 ? "records-omitted" : "no-record",
      window: [startTime, endTime], events, counts, omitted, reportNoticesOmitted: index.reportNoticesOmitted,
      fuseEvidence: "unavailable", meaning: meaning + (events.some(e => e.armingEvidence) ? armingEvidenceMeaning : ""),
      ...(({ strikePlanChanges: { events: changes,
        omittedFromRetained: planChanges.size - changes.length,
        meaning: "Retained strike-plan abort/supersession receipts only; ordinary flight replacement is not inferred." } })) };
  }
function urgentTargetExclusions(view, ship, program = ship.captain?.program) {
    if (!deps.Reflexes || ship.alive === false || !operational(ship, "laser")) return [];
    const installed = (program?.responses || []).find(r => r.payloadDefense)?.payloadDefense;
    const authority = program?.authority;
    const retasks = installed?.laser && authority?.systems?.includes("laser") && (!installed.urgentThreatFallback ||
      authority.moduleMissions && (!authority.moduleSystems || authority.moduleSystems.includes("laser")));
    if (retasks && !installed.urgentThreatFallback) return [];
    const explicit = [];
    for (const e of deps.Reflexes.explicitLaserTargets(ship)) {
      const same = explicit.find(o => o.own === e.own && o.ids.join() === e.ids.join());
      if (same) same.moduleIds.push(e.moduleId); else explicit.push({ ...e, moduleIds: [e.moduleId] });
    }
    if (!explicit.length) return [];
    const gates = { ...deps.Reflexes.payloadDefaults, ...installed };
    const contacts = ctx.engagementContacts(view, ship);
    return deps.Reflexes.payloadThreats({ time: view.time, own: ship, contacts }, gates).flatMap(t => {
      const contact = contacts.find(c => c.id === t.id);
      const lists = explicit.filter(e => !e.ids.some(id => ctx.matchesContact(contact, ctx.canonicalContact(view, id, ship.id)?.id ?? id)));
      return lists.length ? [{ shipId: ship.id, contactId: t.id, tcaSeconds: r1(t.tcaSeconds), missKm: r1(t.missKm),
        evidenceAgeSeconds: r1(ctx.contactAge(view, contact)), positionSigmaKm: r1(contact.positionSigma),
        rangeKm: r1(t.rangeKm), band: gates.band, fallback: !!retasks && !!installed.urgentThreatFallback,
        lists: lists.map(e => ({ moduleIds: e.moduleIds, targetIds: e.ids, own: e.own })) }] : [];
    });
  }
function urgentTargetWarning(view, rows) {
    const open = rows.filter(r => !r.fallback);
    if (!open.length) return null;
    const top = open[0], patch = {};
    for (const list of top.lists) {
      const ids = [...list.targetIds.slice(0, 63), top.contactId];
      if (list.own) patch.moduleMissions = { ...patch.moduleMissions, ...Object.fromEntries(list.moduleIds.map(id => [id, { targetIds: ids }])) };
      else patch.systems = { laser: { mode: "track", targetIds: ids } };
    }
    return { code: "LASER_TARGETS_EXCLUDE_URGENT_THREAT", blocking: false,
      message: `Explicit laser targets exclude ${open.length} fresh closing ${top.band === "any" ? "" : `${top.band}-band `}track${open.length > 1 ? "s" : ""}: ` +
        `${top.contactId} nominal CV pass by ${top.shipId}: ${top.missKm} km in ${top.tcaSeconds} s ` +
        `(measurement age ${top.evidenceAgeSeconds ?? "unknown"} s, track-state position σ ${top.positionSigmaKm ?? "unknown"} km). No installed payload-defense response will retask these lasers.`,
      rows: open.slice(0, 3).map(r => ctx.pick(r, ["shipId", "contactId", "tcaSeconds", "missKm", "rangeKm", "evidenceAgeSeconds", "positionSigmaKm"])),
      ...(open.length > 3 ? { omitted: open.length - 3 } : {}),
      correctiveCall: { tool: "draft_edit", arguments: { snapshotId: ctx.snapshot(view), shipId: top.shipId, patch } },
      options: `Add the contact to targetIds; or set_captain_orders({ships:["${top.shipId}"],preset:"payload-defense",params:{urgentThreatFallback:true},snapshotId}) to append urgent threats after listed targets (listed targets keep precedence); or retain the list.` };
  }
function timeToThreat(view, unranged, nearRange) {
    const live = view.own.filter(s => s.alive !== false && [s.x, s.y].every(ctx.finite));
    const groups = ctx.fleetPicture(view).rows;
    const rows = groups.filter(({ status, representative: c }) => ["current", "aging"].includes(status) &&
      c.kind === "track" && ctx.hasRangedPosition(c) && [c.vx, c.vy].every(ctx.finite))
      .flatMap(g => {
        const c = g.representative, dt = view.time - (ctx.finite(c.epoch) ? c.epoch : view.time);
        const x = c.x + c.vx * dt, y = c.y + c.vy * dt;
        return live.filter(s => (s.layer ?? 0) === (c.layer ?? 0)).map(s => {
          const dx = x - s.x, dy = y - s.y, vx = c.vx - (s.vx || 0), vy = c.vy - (s.vy || 0), range = Math.hypot(dx, dy);
          const v2 = vx * vx + vy * vy, t = v2 > 0 ? Math.max(0, -(dx * vx + dy * vy) / v2) : 0;
          const sigma = ctx.finite(c.positionSigma) && c.positionSigma >= 0 ? c.positionSigma : null;
          return { contactId: c.id, receiverId: c.ownerId ?? c.receiverId ?? null, fleetId: g.id,
            shipId: s.id, rangeKm: r1(range), closingKmS: range > 0 ? r1(-(dx * vx + dy * vy) / range) : 0,
            cpaKm: r1(Math.hypot(dx + vx * t, dy + vy * t)), cpaInSeconds: r1(t),
            observedAt: ctx.measurementEpoch(c), evidenceAgeSeconds: r1(g.evidenceAge), positionSigmaKm: sigma,
            observations: c.observations ?? null };
        });
      }).filter(r => r.closingKmS > 0 && r.cpaKm <= nearRange)
      .sort((a, b) => a.cpaInSeconds - b.cpaInSeconds || a.cpaKm - b.cpaKm);
    if (rows.length) {
      const top = rows[0], g = groups.find(g => g.id === top.fleetId);
      const limits = [g.status === "aging" && "aging measurement",
        top.positionSigmaKm === null ? "unknown position uncertainty" : top.positionSigmaKm > top.cpaKm && "position σ exceeds nominal miss"].filter(Boolean);
      return { status: "conditional-ranged-cv",
        ...(limits.length ? { geometrySupport: `Poorly supported: ${limits.join("; ")}` } : {}),
        ...top, closingTracks: new Set(rows.map(r => r.contactId)).size,
        basis: `Nominal constant-velocity pass within ${nearRange} km; position σ is for the track state, not the pass. Not a hit or intent forecast.` };
    }
    return unranged.count ? { status: "unknown", reason: "Bearing-only evidence has no range; a cue or cross-fix is needed for an estimate." } : null;
  }
function passiveRangeQualification(view, contact) {
    const meta = ctx.projectedCrossFix(contact);
    if (!meta) return null;
    const receiver = contact.ownerId ?? contact.receiverId;
    const members = (meta.members || []).map(id => view.contacts.find(c => c.id === id &&
      (c.ownerId ?? c.receiverId) === receiver)).filter(Boolean);
    const origins = new Map(), angles = [];
    for (const c of members) {
      const id = c.sourceId ?? c.sensorSourceId;
      if (id) origins.set(id, (origins.get(id) || 0) + 1);
    }
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      const a = members[i], b = members[j];
      if (a.sourceId === b.sourceId || ![a.bearing, b.bearing].every(ctx.finite)) continue;
      angles.push(Math.acos(Math.min(1, Math.abs(Math.cos(a.bearing - b.bearing)))) * 180 / Math.PI);
    }
    const age = value => ctx.finite(value) ? r1(Math.max(0, view.time - value)) : null;
    return { status: meta.status, alternatives: meta.alternatives ?? null,
      alternativesKind: meta.status === "ambiguous" ? meta.alternativesKind || "compatible-bearing-associations" : null,
      baselineKm: meta.baselineKm ?? null, rays: meta.rayCount ?? null, originCount: meta.originCount ?? null,
      hypothesesByOrigin: meta.members ? [...origins].map(([id, hypotheses]) => ({ id, hypotheses })) : null,
      memberCoverage: !meta.members ? "unknown" : meta.omittedMembers || members.length < meta.members.length ? "partial" : "complete",
      omittedMembers: (meta.omittedMembers || 0) + (meta.members?.length || 0) - members.length,
      crossingAngleDegrees: angles.length ? [r1(Math.min(...angles)), r1(Math.max(...angles))] : null,
      rayAgeSeconds: [meta.firstRayEpoch, meta.lastRayEpoch].every(ctx.finite) ? [age(meta.lastRayEpoch), age(meta.firstRayEpoch)] : null,
      epochSpreadSeconds: meta.epochSpreadSeconds ?? null,
      basis: "Receiver-local delivered members; latest bearing-line angles, not a unique target association. Missing membership/ray epochs stay unknown.",
      recovery: meta.status === "ambiguous" ?
        "More rays on the same ambiguous bearings need not resolve association. Add a fresh third off-angle origin, a distinctive delivered spectrum or an active ranged return that excludes competing pairings." :
        meta.status === "poor-geometry" ? "Increase transverse baseline/crossing angle and collect fresh rays; repeated near-parallel bearings do not establish range." :
          "Range qualification still requires fresh receiver-local evidence and usable uncertainty; a fit is not firing eligibility." };
  }
function payloadHypotheses(view, { receiver, contact } = {}) {
    if (view.scope !== "commander") return [];
    const live = view.own.filter(s => s.alive !== false && [s.x, s.y].every(ctx.finite) &&
      (!s.inventory || s.inventory.some(m => m.hp > 0)));
    const horizon = Math.max(120, Math.min(600, 2 * ctx.planningWindow(view)));
    const band = (c, kind) => {
      const b = c.bands?.[kind];
      return b && ["present", "weak"].includes(b.state) && ctx.finite(b.confidence) &&
        ctx.finite(b.epoch) && b.epoch <= view.time && view.time - b.epoch <= 30 ?
        ctx.pick(b, ["state", "confidence", "epoch", "snr"]) : null;
    };
    const sigmaAt = (c, dt) => {
      const p = c.covariance;
      if (Array.isArray(p) && p.length === 4 && p.every(r => Array.isArray(r) && r.length === 4 && r.every(ctx.finite))) {
        const xx = p[0][0] + dt * (p[0][2] + p[2][0]) + dt ** 2 * p[2][2];
        const yy = p[1][1] + dt * (p[1][3] + p[3][1]) + dt ** 2 * p[3][3];
        const xy = p[0][1] + dt * (p[0][3] + p[2][1]) + dt ** 2 * p[2][3];
        const v = (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2;
        return v >= 0 ? Math.sqrt(v) : null;
      }
      return ctx.finite(c.positionSigma) && ctx.finite(c.velocitySigma) &&
        c.positionSigma >= 0 && c.velocitySigma >= 0 ? c.positionSigma + dt * c.velocitySigma : null;
    };
    return ctx.fleetPicture(view).rows.flatMap(g => {
      const c = g.members.filter(c => !c.supersededBy && !c.mergedInto && (!contact || c === contact) &&
        (receiver ? ctx.receiverHoldsContact(view, receiver, c) : view.own.some(s => s.id === (c.ownerId ?? c.receiverId))) &&
        ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time && (ctx.contactAge(view, c) ?? Infinity) <= 30 &&
        (c.stateEpoch ?? c.epoch ?? ctx.measurementEpoch(c)) <= view.time &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time)
        .sort((a, b) => ctx.contactAge(view, a) - ctx.contactAge(view, b))[0];
      if (!c) return [];
      const drive = band(c, "drive"), shield = band(c, "shield"), warhead = band(c, "warhead");
      const strong = b => b?.state === "present" && b.confidence >= .5;
      const typed = warhead?.confidence >= .05, boostedShield = strong(drive) && strong(shield);
      if (!typed && !boostedShield) return [];
      if (c.kind !== "track" || !ctx.hasRangedPosition(c) || ![c.vx, c.vy].every(ctx.finite)) return typed && c.kind === "bearing" ?
        [{ id: g.id, contactId: c.id, receiverId: c.ownerId ?? c.receiverId, status: "payload-like-unranged",
          evidence: { drive, shield, warhead }, evidenceAgeSeconds: r1(ctx.contactAge(view, c)), exposed: [],
          exposure: "unknown: bearing-only range/closing/TCA", assumption: "Hypothesis, not payload identity or arming evidence." }] : [];
      const dt = Math.max(0, view.time - (c.stateEpoch ?? c.epoch ?? ctx.measurementEpoch(c)));
      const x = c.x + c.vx * dt, y = c.y + c.vy * dt;
      const exposed = live.filter(s => (s.layer ?? 0) === (c.layer ?? 0)).flatMap(s => {
        const dx = x - s.x, dy = y - s.y, vx = c.vx - (s.vx || 0), vy = c.vy - (s.vy || 0);
        const range = Math.hypot(dx, dy), speed = Math.hypot(vx, vy);
        const closing = range > 0 ? -(dx * vx + dy * vy) / range : 0;
        if (!(closing > 0) || !(speed > 0) || !typed && closing < 10) return [];
        const t = -(dx * vx + dy * vy) / speed ** 2;
        if (t < 0 || t > horizon) return [];
        const miss = Math.hypot(dx + vx * t, dy + vy * t), sigma = sigmaAt(c, dt + t);
        const blast = view.rules.blastRadius ?? 12, radius = blast + (s.radius ?? 1.2);
        if (miss > radius + (sigma === null ? 200 : 3 * sigma)) return [];
        return [{ shipId: s.id, rangeKm: r1(range), closingKmS: r1(closing), tcaSeconds: r1(t),
          closestApproachKm: r1(miss), sigmaAtCPAKm: ctx.finite(sigma) ? r1(sigma) : null,
          timingSigmaSeconds: ctx.finite(sigma) ? r1(sigma / speed) : null,
          blastReferenceKm: r1(radius), exposure: sigma === null ? "uncertainty-unknown" : "within-conditional-3sigma-blast-envelope" }];
      }).sort((a, b) => a.tcaSeconds - b.tcaSeconds || a.closestApproachKm - b.closestApproachKm);
      return exposed.length ? [{ id: g.id, contactId: c.id, receiverId: c.ownerId ?? c.receiverId,
        status: "possible-incoming-payload", evidence: { drive, shield, warhead }, evidenceAgeSeconds: r1(ctx.contactAge(view, c)),
        exposed, assumption: "CV estimate/covariance only; unknown manoeuvres/association changes are not bounded. Drive bands do not measure acceleration. Not payload identity, arming or survival proof." }] : [];
    }).sort((a, b) => (a.exposed[0]?.tcaSeconds ?? Infinity) - (b.exposed[0]?.tcaSeconds ?? Infinity));
  }
function payloadSummary(rows, limit = 2) {
    return { count: rows.length, rows: rows.slice(0, limit).map(r => ({
      ...ctx.pick(r, ["contactId", "receiverId", "status", "evidenceAgeSeconds"]),
      bands: Object.entries(r.evidence).filter(([, b]) => b).map(([kind, b]) => `${kind}:${b.state}`),
      exposed: r.exposed.slice(0, 3), omittedExposed: Math.max(0, r.exposed.length - 3),
      inspect: { kind: "contact", id: r.contactId, shipId: r.receiverId, facet: "payload-risk" } })),
      omitted: Math.max(0, rows.length - limit), basis: "Delivered-evidence hypothesis; conditional CV exposure, not detection of a warhead or a survival forecast." };
  }
function incomingPayloadWarning(rows) {
    const ranged = rows.filter(r => r.exposed.length);
    if (!ranged.length) return null;
    const top = ranged[0], hit = top.exposed[0];
    return { code: "POSSIBLE_INCOMING_PAYLOAD", blocking: false,
      message: `Game-piece hypothesis: ${top.contactId}, possible payload (${Object.entries(top.evidence).filter(([, b]) => b).map(([k, b]) => `${k === "warhead" ? "payload-module band" : k} ${b.state}`).join(", ")})` +
        `; conditional CV pass by ${hit.shipId} in ${hit.tcaSeconds}s, miss ${hit.closestApproachKm}km, sigma ${hit.sigmaAtCPAKm ?? "unknown"}km at pass; measurement age ${top.evidenceAgeSeconds ?? "unknown"}s.`,
      count: ranged.length, inspect: { tool: "inspect", kind: "contact", id: top.contactId, shipId: top.receiverId, facet: "payload-risk" },
      recovery: "Inspect contact payload-risk; preview surface-clear movement and capture/coupling cost, or prepare authorized defensive game orders. Laser eligibility and shields do not guarantee avoiding the payload's area damage in the game." };
  }
function sealReview(view, command = {}, validity = null, threats = payloadHypotheses(view), knownCoverage = null) {
    const coverage = knownCoverage || deps.Commands.orderCoverage(view.own, command, view.time, [], view), clock = ctx.objectiveClock(view);
    return { commitment: view.source.submitted ? "sealed" : "not-sealed",
      commandValidity: validity === true ? "valid-command-not-safe" : validity === false ? "blocked" : "not-validated",
      coverage: { addressed: coverage.addressed, total: coverage.total, unaddressed: coverage.unaddressed.length },
      payloadHypotheses: payloadSummary(threats, 1),
      ...(clock ? { objective: { ...ctx.pick(clock, ["level", "slackSeconds", "earliestIfResumedNow", "latestResumeAt", "defenderLowerBound", "holdContestPast"]),
        conditional: "Unchanged own hardware, uninterrupted capture/coupling and assumed travel; unknown opposing actions may invalidate it." } } : {}),
      execution: "Schema/hardware/geometry and bounded guidance validation do not certify survival. Validate the exact revision, review conditional risks, then explicitly seal." };
  }
function compactSealReview(review) {
    const top = review.payloadHypotheses.rows?.[0];
    const exposedHulls = top ? top.status === "payload-like-unranged" ? null :
      top.exposed.length + (top.omittedExposed || 0) : review.payloadHypotheses.exposedHulls ?? 0;
    return { ...ctx.pick(review, ["commitment", "commandValidity", "coverage"]),
      ...(review.objective ? { objective: ctx.pick(review.objective,
        ["level", "slackSeconds", "earliestIfResumedNow", "latestResumeAt", "defenderLowerBound", "holdContestPast"]) } : {}),
      payloadHypotheses: { count: review.payloadHypotheses.count, ...(review.payloadHypotheses.count ? {
        closest: top ? { ...ctx.pick(top, ["contactId", "evidenceAgeSeconds"]), ...(top.exposed[0] ?
          ctx.pick(top.exposed[0], ["shipId", "tcaSeconds", "closestApproachKm", "sigmaAtCPAKm"]) : { status: "bearing-only-no-range" }) } :
          review.payloadHypotheses.closest ?? null,
        exposedHulls, omittedExposureRows: exposedHulls === null ? null : Math.max(0, exposedHulls - 1),
        omittedHypothesisRows: Math.max(0, review.payloadHypotheses.count - 1),
        detail: { kind: "contact", facet: "payload-risk" } } : {}) },
      execution: "Conditional CV/objective estimates; zero blockers does not certify safety." };
  }
function idleHullBrief(view) {
    const rows = ctx.idleHulls(view), groups = new Map();
    for (const row of rows) {
      const ship = view.own.find(s => s.id === row.shipId);
      const kit = Object.entries(deps.Commands.taskSummary(ship, view.time).capabilities).map(([type, n]) => `${type}${n}`).join(" ");
      if (!groups.has(kit)) groups.set(kit, []);
      groups.get(kit).push(row.shipId);
    }
    const held = rows.filter(r => r.acknowledged).map(r => r.shipId);
    return { count: rows.length, ...(held.length ? { held: held.length } : {}),
      groups: [...groups].slice(0, 6).map(([kit, shipIds]) => ({ kit, shipIds: shipIds.slice(0, 8), ...(shipIds.length > 8 ? { omitted: shipIds.length - 8 } : {}) })),
      ...(groups.size > 6 ? { omittedGroups: groups.size - 6 } : {}),
      meaning: "Coasting with no flight task, capture or targeted system. continue_orders or hold keeps them idle; that is a choice." };
  }
function captainBriefings(view, command = {}) {
    const ships = view.own.filter(s => s.alive !== false && (!s.inventory || s.inventory.some(m => m.hp > 0)));
    const records = ships.map(ship => {
      const next = draftedCaptain(ship, command, view.time);
      const program = next?.directive.program || ship.captain?.fleetDirective?.program || ship.captain?.program;
      return { shipId: ship.id, text: deps.CaptainOrders.tacticalBriefing(program), staged: !!(next?.policyChanged || next?.briefingStaged) };
    });
    const authored = records.filter(r => r.text), missing = records.filter(r => !r.text);
    return { total: ships.length, briefed: authored.length,
      rows: authored.slice(0, 6).map(r => ({ shipId: r.shipId, briefing: r.text.slice(0, 160),
        ...(r.staged ? { staged: true } : {}), omittedCharacters: Math.max(0, r.text.length - 160),
        inspect: { kind: "officers", id: r.shipId, facet: "directive" } })),
      omitted: Math.max(0, authored.length - 6),
      missing: { count: missing.length, shipIds: missing.slice(0, 8).map(r => r.shipId), omitted: Math.max(0, missing.length - 8) } };
  }
function requiresCaptainBrief(ship, staged) {
    const routing = ship.officerRouting;
    // A previous invocation's capabilities do not establish current configuration.
    const conversation = routing?.availabilityBasis === "last-recorded-policy" ? undefined : routing?.available?.conversation;
    const deterministicOnly = !!ship.patternSlot || routing?.mode === "deterministic-only" || !!routing?.deterministicOnly;
    const program = staged || ship.captain?.program;
    if (deterministicOnly || conversation === false || program?.mode === "hold" || !program && routing?.mode === "hold/no-captain") return false;
    if (program && typeof program.orders !== "string" || deps.CaptainOrders.needsCompile(staged)) return true;
    return deps.CaptainOrders.programRouting(program, {
      conversation: conversation === true || !program || deps.CaptainOrders.defaultProgram(program),
    }).modelEnabled;
  }
function firstPlanningGaps(view, command, strikeShipIds = []) {
    const groups = new Map((command.groups || []).flatMap(g => g.shipIds.map(id => [id, g])));
    const strike = new Set(strikeShipIds);
    const held = new Set(deps.Commands.holdIds(command));
    const purposeful = new Set((command.holdPurposes || []).flatMap(entry =>
      entry.purpose?.trim() && (ctx.finite(entry.reviewAfterSeconds) || entry.untilTurn > view.source.turn) ? entry.shipIds : []));
    const requiresBrief = [], unbriefed = [], untasked = [];
    for (const ship of deps.Commands.projectTopology(view.own, command)) {
      if (ship.alive === false || ship.inventory && !ship.inventory.some(m => m.hp > 0)) continue;
      const group = groups.get(ship.id);
      if (requiresCaptainBrief(ship, group?.captain)) {
        requiresBrief.push(ship.id);
        const brief = deps.CaptainOrders.tacticalBriefing(deps.Commands.effectiveCaptainDirective(ship, group, view.time).program);
        if (typeof brief !== "string" || !brief.trim()) unbriefed.push(ship.id);
      }
      const effective = group ? { ...ship,
        ...(group.flight ? { flight: group.flight, flightProgress: undefined } : {}),
        systems: Object.fromEntries([...new Set([...Object.keys(ship.systems || {}), ...Object.keys(group.systems || {})])]
          .map(kind => [kind, deps.Commands.mergeMission(ship.systems?.[kind], group.systems?.[kind] ?? {})])),
        inventory: ship.inventory?.map(module => {
          const task = group.moduleMissions?.[module.id];
          return module.type === "capture" ? task !== undefined ?
            { ...module, mission: task, captureState: null } : module :
            { ...module, mission: deps.Commands.moduleSettings(ship, module, group) };
        }),
      } : ship;
      const task = deps.Commands.taskSummary(effective, view.time, view), old = ctx.holdStatus(view, ship, task.idleSince ?? -Infinity);
      if (!strike.has(ship.id) && task.task === "idle-coast" && !(held.has(ship.id) && purposeful.has(ship.id)) && !(old?.purpose && !old.due))
        untasked.push(ship.id);
    }
    return { requiresBrief, unbriefed, untasked };
  }
function processWarnings(view, command = {}) {
    if (view.scope !== "commander" || view.source.phase !== "planning") return [];
    const missing = captainBriefings(view, command).missing;
    const layer2 = ctx.idleHulls(view).filter(row => {
      const ship = view.own.find(s => s.id === row.shipId), hold = ctx.holdStatus(view, ship, row.idleSince ?? -Infinity);
      return ship.layer === 2 && (!hold?.purpose || hold.due);
    });
    return [
      ...(missing.count ? [{ code: "CAPTAIN_BRIEFING_MISSING", blocking: false, ...missing,
        message: `${missing.count} captains lack tactical intent.`,
        recovery: "Use briefAll for unbriefed hulls. Defer only if no hull requires a brief." }] : []),
      ...(layer2.length ? [{ code: "LAYER2_PURPOSE_REVIEW", blocking: false, count: layer2.length,
        shipIds: layer2.slice(0, 8).map(r => r.shipId), omitted: Math.max(0, layer2.length - 8),
        [reviewSubjects]: layer2.map(r => r.shipId),
        message: `${layer2.length} idle layer-2 hulls need a purpose/commit-point review.`,
        recovery: ctx.advisoryRecovery.LAYER2_PURPOSE_REVIEW }] : []),
    ];
  }
function boundaryReviewFacts(view) {
    const { turn, turnReport } = view.source, start = turnReport?.startTime;
    const routes = [], departureRoutes = [], ended = [], threats = new Map(), dead = [];
    const noteThreat = row => {
      const key = `${row.shipId}:${row.kind}`;
      if (row.tier > (threats.get(key)?.tier || 0)) threats.set(key, row);
    };
    const noteEnd = (shipId, at) => {
      if (ctx.finite(start) && ctx.finite(at) && at >= start && at <= view.time &&
          !ended.some(row => row.shipId === shipId && row.at === at)) ended.push({ shipId, at });
    };
    const nearRange = view.rules.engagementRange ?? 2000;
    const receiverTracks = new Map();
    for (const c of view.contacts) {
      const owner = c.ownerId ?? c.receiverId, age = ctx.contactAge(view, c);
      if (!owner || c.kind !== "track" || c.mergedInto || c.supersededBy || !ctx.finite(c.deliveredAt) || c.deliveredAt > view.time ||
          age === null || age > 10 || ctx.measurementEpoch(c) > view.time || ![c.x, c.y].every(ctx.finite)) continue;
      if (!receiverTracks.has(owner)) receiverTracks.set(owner, []);
      receiverTracks.get(owner).push(c);
    }
    const fire = new Set(ctx.finite(start) ? ctx.eventRecords(view).map(r => r.event).filter(e =>
      e.type === "combat-light-received" && (e.at ?? e.time) > start && (e.at ?? e.time) <= view.time).map(e => e.shipId) : []);
    for (const ship of view.own) {
      const alive = ship.alive !== false && (!ship.inventory || ship.inventory.some(m => m.hp > 0));
      const legs = deps.Commands.remainingExecutableLegs(ship, view.time);
      const slots = ctx.captureSlots(view, ship);
      const empty = (slots.hardware || []).filter(m => m.hp > 0 && !slots.occupied.has(m.id) && !slots.unknownOccupancy.has(m.id));
      const slotsAvailable = flight => empty.some(m => !flight.moduleId || m.id === flight.moduleId);
      const invalidFor = (target, flight) => target?.status === "invalidated" && target.bodyId === flight.bodyId;
      const hullCapture = legs.filter(l => l?.mode === "capture" && slotsAvailable(l));
      const loaded = slots.hardware?.some(m => m.hp > 0 && slots.occupied.has(m.id));
      const departing = loaded && alive && (ship.layer ?? 0) === 0 && (plannedDeparture(view, ship, legs) ||
        deps.Commands.ballisticDeparture(ship, view.time, view));
      if (departing) departureRoutes.push(ship.id);
      const route = hullCapture.some(f => !invalidFor(ship.captureTarget, f));
      const moduleRoute = empty.some(m => {
        const state = m.captureState, flight = state?.flight ?? m.mission;
        if (flight?.mode !== "capture" || !slotsAvailable(flight)) return false;
        const mirrorsHull = state?.originId === ship.id && typeof state.binding === "string" && !state.binding.startsWith("explicit:");
        if (mirrorsHull && !hullCapture.some(leg => leg.bodyId === flight.bodyId && leg.cargoId === flight.cargoId)) return false;
        const ownTarget = state?.captureTarget, invalid = invalidFor(ownTarget, flight) ? ownTarget :
          mirrorsHull && invalidFor(ship.captureTarget, flight) ? ship.captureTarget : null;
        if (invalid) noteEnd(ship.id, invalid.invalidatedAt);
        return !invalid && !["invalidated", "complete", "failed"].includes(state?.extraction?.status);
      });
      if (alive && (route || moduleRoute || departing)) routes.push(ship.id);
      if (!alive && ship.inventory?.length !== 0) dead.push(ship.id);
      if (route) noteEnd(ship.id, ship.flightProgress?.failure?.time);
      if (hullCapture.some(f => invalidFor(ship.captureTarget, f))) noteEnd(ship.id, ship.captureTarget.invalidatedAt);
      if (!alive) continue;
      let tier = 0, contactId = null, kind = null;
      for (const c of receiverTracks.get(ship.id) || []) {
        if ((c.layer ?? 0) !== (ship.layer ?? 0) || ![ship.x, ship.y].every(ctx.finite)) continue;
        const dt = view.time - (c.stateEpoch ?? c.epoch ?? view.time);
        const range = Math.hypot(c.x + (c.vx ?? 0) * dt - ship.x, c.y + (c.vy ?? 0) * dt - ship.y);
        const near = range <= nearRange / 4 ? 2 : range <= nearRange ? 1 : 0;
        if (near > tier) { tier = near; contactId = c.id; kind = "nearby ranged contact"; }
      }
      if (fire.has(ship.id) || ctx.finite(start) && ship.incomingBeams?.groups?.some(g => g.lastAt > start && g.lastAt <= view.time))
        noteThreat({ shipId: ship.id, tier: 3, kind: "received fire" });
      if (tier) noteThreat({ shipId: ship.id, tier, kind, ...(contactId ? { contactId } : {}) });
    }
    for (const hypothesis of payloadHypotheses(view)) for (const { shipId, tcaSeconds } of hypothesis.exposed) {
      const tier = tcaSeconds <= 60 ? 5 : 4;
      noteThreat({ shipId, tier, kind: "possible incoming payload", contactId: hypothesis.contactId });
    }
    return { turn, routes, departureRoutes, ended, threats: [...threats.values()], dead, score: view.source.objectives?.score?.[view.source.side] };
  }
function previousReview(current, baseline) {
    return ctx.finite(baseline?.review?.turn) && baseline.review.turn < current.turn ? baseline.review : null;
  }
function materialReview(view, context = {}, damage) {
    if (view.source.phase !== "planning" || !(view.source.turn > 0)) return null;
    const facts = context.current?.review || boundaryReviewFacts(view), prior = previousReview(facts, context.baseline);
    const knownDead = new Set(prior?.dead || []);
    const lost = new Set((damage || ownDamageSummary(view)).destroyedShips.filter(id => !knownDead.has(id)));
    if (prior) {
      const before = new Set(context.baseline.ships.map(s => s.id));
      for (const id of facts.dead) if (before.has(id) && !knownDead.has(id)) lost.add(id);
    }
    const changes = [];
    if (lost.size) changes.push({ change: "hull loss", shipIds: [...lost] });
    const scored = ctx.finite(facts.score) && ctx.finite(prior?.score) && facts.score > prior.score;
    const newEnd = facts.ended.some(row => !prior?.ended?.some(old => old.shipId === row.shipId && old.at === row.at));
    if (!scored && !facts.routes.length && (prior?.routes.length || newEnd))
      changes.push({ change: "last objective route lost" });
    const before = new Map((prior?.threats || []).map(row => [`${row.shipId}:${row.kind}`, row.tier]));
    const threats = prior ? facts.threats.filter(row => row.tier > (before.get(`${row.shipId}:${row.kind}`) || 0))
      .sort((a, b) => b.tier - a.tier) : [];
    if (threats.length) changes.push({ change: "threat worsened", shipIds: [...new Set(threats.map(r => r.shipId))],
      threats: threats.slice(0, 3).map(row => ctx.pick(row, ["shipId", "kind", "contactId"])) });
    if (!changes.length) return null;
    return { code: "MATERIAL_CHANGE_REVIEW", changes: changes.map(row => ({ ...row,
      ...(row.shipIds?.length > 8 ? { shipIds: row.shipIds.slice(0, 8), omitted: row.shipIds.length - 8 } : {}) })),
      message: [lost.size && "Lost hulls cannot carry out their orders.", changes.some(r => r.change === "last objective route lost") &&
        "Standing orders now have no active capture or extraction route.", threats.length && "Standing orders may leave those hulls exposed."].filter(Boolean).join(" "),
      recovery: "Revise orders or deliberately retain them. Revise or affirm existing opponent hypotheses." };
  }
const coalescedReviews = new Set(["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW", "RESERVE_REVIEW",
    "OWN_HULLS_WITHOUT_TASK", "ACQUISITION_BLOCKED", "SENSOR_COVERAGE_GAP", "NO_PREPARED_REFLEXES"]);
const reviewSubjects = Symbol("review subjects");
function coalesceReviews(warnings, context) {
    const current = context.current?.review;
    if (!current || !context.coalesceWarnings) return warnings;
    const previous = previousReview(current, context.baseline);
    const prior = current.previousWarnings ?? previous?.warnings ?? {};
    current.previousWarnings = prior;
    current.warnings = {};
    for (const [i, w] of warnings.entries()) {
      if (w.code === "SENSOR_CUE_STALE") {
        const notices = w[reviewSubjects];
        const subjects = [], before = new Set(prior[w.code]?.subjects);
        let unseen;
        for (const row of notices) {
          const cue = [row.shipId, row.moduleId, row.groupId, row.cue, row.localId, row.effectiveWriter];
          const keys = [];
          if (row.cueStatus === "stale-pinned") keys.push(JSON.stringify(cue));
          if (row.fresherEvidence) keys.push(JSON.stringify([...cue, row.fresherEvidence.contactId]));
          subjects.push(...keys);
          if (!unseen && keys.some(key => !before.has(key))) unseen = row;
        }
        current.warnings[w.code] = { subjects, count: subjects.length };
        warnings[i] = unseen ? staleCueWarning(unseen, notices.length) : null;
        continue;
      }
      if (w.code !== "NO_PREPARED_REFLEXES") continue;
      const signature = current.warnings[w.code] ??= { subjects: [], count: 0 };
      signature.subjects.push(...w[reviewSubjects]);
      signature.count = signature.subjects.length;
    }
    return warnings.filter(w => {
      if (!w) return false;
      if (!coalescedReviews.has(w.code)) return true;
      const before = prior[w.code];
      if (w.code === "NO_PREPARED_REFLEXES") {
        const { subjects, count } = current.warnings[w.code];
        return !before || count !== before.count || subjects.some(id => !before.subjects.includes(id));
      }
      const subjects = w[reviewSubjects] ?? w.shipIds ?? (w.shipId ? [w.shipId] : []);
      const count = w.count ?? (w[reviewSubjects] ? subjects.length : subjects.length + (w.omittedShips ?? 0));
      const signature = { subjects, count };
      current.warnings[w.code] = signature;
      return !before || count > before.count || subjects.some(id => !before.subjects.includes(id));
    });
  }
function staleCueWarning(row, count) {
    const fresher = row.fresherEvidence;
    return { code: "SENSOR_CUE_STALE", blocking: false, count, shipId: row.shipId,
      effectiveWriter: row.effectiveWriter, cueStatus: row.cueStatus,
      message: `${row.moduleId} cues ${row.cue} (${row.evidenceAgeSeconds}s old; ${row.effectiveWriter}).` +
        (fresher ? ` Fresher delivered ${fresher.contactId} is ${r1(fresher.evidenceAgeSeconds)}s old; identity is unconfirmed.` :
          " The authored cue retains expired evidence, not a current track."),
      ...(fresher ? {
        recovery: "Review the delivered candidate; the corrective call explicitly re-cues this aperture and retains its other group settings.",
        correctiveCall: fresher.correctiveCall
      } : {
        recovery: "Review the aperture; switch to auto search, widen for reacquisition, or retask with fresh delivered evidence.",
        inspect: { kind: "ship", id: row.shipId, facet: "sensing" }
      }) };
  }
function unrangedOptions(view, unranged, idle) {
    const top = unranged.rows[0];
    if (!top) return [];
    const live = view.own.filter(s => s.alive !== false), idleIds = new Set(idle.groups.flatMap(g => g.shipIds));
    const byIdle = list => list.sort((a, b) => Number(idleIds.has(b.id)) - Number(idleIds.has(a.id)));
    const sensors = byIdle(live.filter(s => operational(s, "sensor")));
    const warheads = live.filter(s => operational(s, "warhead") &&
      !deps.Commands.remainingExecutableLegs(s, view.time).some(leg => leg.mode === "strike"));
    const observerId = top.bearingObserverId ?? top.receiverId, options = [];
    const localSensors = sensors.filter(s => (s.layer ?? 0) === top.layer);
    const receiver = observerId === top.receiverId && localSensors.find(s => s.id === observerId);
    const ids = list => JSON.stringify(list.slice(0, 3).map(s => s.id));
    const stage = (hulls, action) => `orders(${JSON.stringify({ snapshotId: ctx.snapshot(view), stage: true,
      changes: [{ hulls: hulls.slice(0, 3).map(s => s.id), actions: [action] }] })})`;
    if (receiver) options.push(`Cue: ${stage([receiver], { action: "sensor",
      settings: { mode: "track", targetId: top.contactId, active: true } })} (receiver-local ID; active emission exposes it).`);
    else if (sensors.length && ctx.finite(top.bearing))
      options.push(`Bearing measured at ${observerId ?? "an unknown receiver"}; do not cue another hull from that angle. Use separated receivers to cross-fix.`);
    const probes = localSensors.filter(s => s.id !== observerId && operational(s, "drive") && !operational(s, "capture"));
    if (probes.length)
      options.push(`Cross-fix: separate passive probes ${ids(probes)} using orders({snapshotId,stage:true,changes:[{hulls:${ids(probes.slice(0, 1))},actions:[{action:"waypoint",point:{x,y}}]}]}). Supply a different local x,y waypoint per probe; fresh separated rays can give range.`);
    if (sensors.length) options.push(`Captain: ${stage(sensors, { action: "captain",
      program: { presets: ["range-the-shooter"] } })} cues along each hull's own fresh received-fire bearings.`);
    if (warheads.length) options.push(`Game payload move: ${stage(warheads.slice(0, 1), { action: "strike",
      contactId: top.id })} waits for range within its timeout. Or ${stage(warheads, { action: "captain",
      program: { presets: ["launch-on-threat"] } })}.`);
    return options;
  }
function unsealedDecision(view, { draft = null, decisionEnded = false, acceptedTurn = null, pendingMutation = false } = {}) {
    const s = view.source;
    if (draft?.input?.phase && draft.input.phase !== "orders") draft = null;
    const draftTurn = draft?.input?.turn;
    if (s.phase !== "planning" || s.submitted || s.resolving || pendingMutation ||
      s.planningClock?.flagFall && s.turn <= s.planningClock.flagFall.turn ||
      draftTurn !== undefined && draftTurn !== s.turn ||
      acceptedTurn === s.turn || (draft ? draft.snapshotId !== ctx.snapshot(view) : !decisionEnded)) return null;
    return { code: "DECISION_NOT_SEALED", message: `${draft?.valid ? "Validated" : draft ? "Edited" : "Ended"} decision is NOT SEALED. ` +
      "Edits, validation and a final text reply install no orders; standing orders remain unchanged.",
      ...(draft ? { draftId: draft.id, revision: draft.revision ?? 1, validated: !!draft.valid, stale: false } : {}),
      ...(decisionEnded ? { decisionEndedWithoutCommit: true } : {}),
      correctiveCall: draft?.valid ?
        { tool: "seal_draft", draftId: draft.id, snapshotId: draft.snapshotId } : draft ?
          { tool: "validate_draft", draftId: draft.id, snapshotId: draft.snapshotId } : { tool: "situation" },
      recovery: "Validate the exact edited revision, then explicitly seal_draft. No automatic sealing occurs." };
  }
function ownStrikeOutcome(view) {
    const { phase, strikePlans, turnReport } = view.source;
    const { startTime, endTime } = turnReport || {};
    if (view.scope !== "commander" || phase !== "planning" || !ctx.finite(startTime) || endTime !== view.time || startTime >= endTime)
      return null;
    const recent = at => ctx.finite(at) && at > startTime && at <= endTime;
    let selected;
    for (const plan of strikePlans || []) {
      const rows = [];
      for (const slot of plan.slots) {
        const { terminal, loss, expenditure, fallback } = slot.slotExecution || {};
        const closed = ["ended", "aborted", "deviated"].includes(slot.status) && recent(slot.statusAt);
        const terminalEnd = ["failed", "completed"].includes(terminal?.status) && recent(terminal.endedAt);
        const lost = recent(loss?.at) || (closed && slot.reason === "hull-ended" && loss);
        const spent = expenditure?.status === "detonated" && recent(expenditure.at);
        const failed = ["coasting-after-failure", "fallback-entered"].includes(fallback?.status) && recent(fallback.at);
        if (!closed && !terminalEnd && !lost && !spent && !failed) continue;
        rows.push({ priority: lost ? 0 : failed || terminal?.status === "failed" || slot.status === "deviated" ? 1 : 2,
          at: Math.max(closed ? slot.statusAt : -Infinity, terminalEnd ? terminal.endedAt : -Infinity,
            lost && ctx.finite(loss.at) ? loss.at : -Infinity, spent ? expenditure.at : -Infinity, failed ? fallback.at : -Infinity),
          row: { shipId: slot.shipId, slotKey: slot.slotKey,
            ...(closed ? ctx.pick(slot, ["status", "reason", "statusAt"]) : {}),
            ...(terminalEnd || lost && terminal?.status === "not-reached" ? { terminal: ctx.pick(terminal, ["status", "endedAt", "reason"]) } : {}),
            ...(lost ? { loss: ctx.pick(loss, ["status", "at", "cause"]) } : {}),
            ...(spent ? { expenditure: ctx.pick(expenditure, ["status", "at"]) } : {}),
            ...(failed ? { fallback: ctx.pick(fallback, ["status", "at", "mode", "reason"]) } : {}) } });
      }
      rows.sort((a, b) => a.priority - b.priority || b.at - a.at);
      if (rows.length && (!selected || rows[0].priority < selected.rows[0].priority ||
          rows[0].priority === selected.rows[0].priority && rows[0].at > selected.rows[0].at))
        selected = { id: `strike:${plan.id}`, rows };
    }
    if (!selected) return null;
    return { code: "OWN_STRIKE_OUTCOME", rows: selected.rows.slice(0, 3).map(entry => entry.row),
      omitted: Math.max(0, selected.rows.length - 3),
      inspect: { tool: "inspect", arguments: { kind: "pattern", facet: "slots", id: selected.id, snapshotId: ctx.snapshot(view) } } };
  }
function activeStrikeSlotReview(view, plan, slot, ship, exact = false) {
    const execution = slot.slotExecution, terminal = execution?.terminal, progress = ship?.flightProgress, target = plan.target;
    if (view.scope !== "commander" || view.source.phase !== "planning" ||
        !ship?.alive || (ship.layer ?? 0) !== 0 || progress?.status !== "running" ||
        target?.kind !== "delivered-track" || !ctx.finite(plan.installedAt) || plan.installedAt > view.time ||
        ["ended", "aborted"].includes(slot.status) || slot.reason === "flight-superseded" ||
        !["active", "not-reached"].includes(terminal?.status) || execution.expenditure?.status === "detonated") return null;
    const legs = ship.flight?.legs, current = legs?.[progress.index];
    const entered = terminal.status === "active";
    const strike = entered ? current : legs?.find(leg => leg.mode === "strike");
    if (strike?.mode !== "strike" || (entered ? !ctx.finite(terminal.startedAt) || terminal.startedAt > view.time ||
        ship.interceptPlan?.execution?.terminalReason :
        !["burn", "coast"].includes(current?.mode))) return null;

    const { contact, via } = ctx.resolveReceiverContact(view, strike.contactId, ship.id, { localOnly: true });
    const epoch = contact?.measurementEpoch ?? contact?.measurement?.epoch ?? contact?.provenance?.observedAt;
    const delivered = ctx.finite(contact?.deliveredAt) && contact.deliveredAt <= view.time &&
      !(contact.receivedAt > view.time);
    const measuredAt = delivered && ctx.finite(epoch) && epoch <= view.time ? epoch : null;
    const ageSeconds = measuredAt === null ? null : view.time - measuredAt;
    const ranged = contact?.kind === "track" && ctx.hasRangedPosition(contact) &&
      [contact.vx, contact.vy, contact.stateEpoch ?? contact.epoch].every(ctx.finite);
    const status = measuredAt === null ? via === "ambiguous-delivered-alias" ? "ambiguous-designation" : "range-unavailable" :
      contact.kind === "bearing" ? "bearing-only" : !ranged ? "range-unavailable" :
      ageSeconds > 180 ? "range-stale" : ageSeconds > 10 ? "range-aging" : "range-current";
    // The retained launch estimate names only its source receiver. Sharing a picture now
    // does not establish that another slot held the same original measurement at launch.
    const baseline = ranged && target.sourceHullId === ship.id && contact.id === target.contactId &&
      ctx.finite(target.measuredAt) && target.measuredAt <= plan.installedAt ? target.measuredAt : null;
    const launchComparison = baseline === null || measuredAt === null ? "unknown" :
      measuredAt > baseline ? "newer" : measuredAt === baseline ? "unchanged" : "older";
    const readiness = ship.payloadReadiness, pass = readiness?.pass;
    const outsideEffect = entered && ranged && ageSeconds !== null && ageSeconds <= 180 &&
      readiness?.at === view.time && readiness.requestedId === strike.contactId && readiness.localId === contact.id &&
      readiness.evidence?.observedAt === measuredAt && ctx.finite(pass?.blastRadiusKm) &&
      ctx.finite(pass.estimatedClosestApproachAt) && pass.estimatedClosestApproachAt >= view.time &&
      ctx.finite(pass.estimatedMissKm) && pass.estimatedMissKm > pass.blastRadiusKm;
    return { phase: entered ? "terminal-entered" : current.mode === "coast" ? "preterminal-coast" : "preterminal-boost",
      ...(entered ? { terminalStartedAt: terminal.startedAt } : {}),
      designation: { status, launchComparison, ...(exact ? { requestedId: strike.contactId } : {}),
        ...(baseline === null ? {} : { launchMeasuredAt: baseline }),
        ...(measuredAt === null ? {} : { contactId: contact.id, measuredAt, ageSeconds,
          ...(ranged ? { measuredAfterInstall: measuredAt > plan.installedAt } : {}) }) },
      ...(outsideEffect ? { heldCvPassOutsideEffect: ctx.pick(pass, ["estimatedClosestApproachAt", "estimatedMissKm", "blastRadiusKm"]) } : {}) };
  }
function activeStrikeReview(view, live) {
    const plans = view.source.strikePlans;
    if (!plans?.length) return null;
    const ships = new Map(live.map(ship => [ship.id, ship])), at = ctx.snapshot(view), rows = [];
    for (const plan of plans) for (const [cursor, slot] of plan.slots.entries()) {
      const current = activeStrikeSlotReview(view, plan, slot, ships.get(slot.shipId));
      if (current) rows.push({ shipId: slot.shipId, slotKey: slot.slotKey, ...current,
        inspect: { tool: "inspect", arguments: { kind: "pattern", facet: "slots", id: `strike:${plan.id}`, snapshotId: at, cursor } } });
    }
    if (!rows.length) return null;
    const priority = row => row.designation.status === "range-current" ? Number(!!row.heldCvPassOutsideEffect) :
      row.designation.status === "range-aging" ? 1 : 2;
    rows.sort((a, b) => priority(b) - priority(a) || Number(b.phase === "terminal-entered") - Number(a.phase === "terminal-entered"));
    return { rows: rows.slice(0, 3), omitted: Math.max(0, rows.length - 3),
      meaning: "Terminal entry is not arming or detonation. measuredAfterInstall compares the local measurement to installation time, even when launchComparison is unknown. A launch baseline is retained only for the source receiver. A pass shown is a held-evidence CV estimate, not a guidance forecast or hit. Review or deliberately retain through ordinary orders." };
  }
function ownStrikeReceiptNotice(view) {
    if (view.source.phase !== "planning") return null;
    const execution = ownStrikeExecution(view.source, view);
    return execution.rows.length ? { code: "OWN_STRIKE_RECEIPTS", ...execution, rows: execution.rows.map(row => ({
      ...row, inspect: { tool: "inspect", arguments: { kind: "flight", id: row.shipId, facet: "full", snapshotId: ctx.snapshot(view) } },
    })) } : null;
  }
function terminalDecisionInput(view, draft) {
    const { phase, submitted, resolving, ownPending, turn } = view.source;
    if (phase !== "planning") return {};
    if (submitted && ownPending) return { command: ownPending, flightSource: "sealed-pending" };
    if (!submitted && !resolving && draft?.snapshotId === ctx.snapshot(view) && draft.input?.command &&
      (draft.input.phase === undefined || draft.input.phase === "orders") &&
      (draft.input.turn === undefined || draft.input.turn === turn))
      return { command: draft.input.command, flightSource: "draft" };
    return {};
  }
function extractionRadius(view) {
    const layers = view.source.layers || view.source.public?.layers || [];
    return layers.find(l => l.layer === 0)?.outerRadius ?? view.rules.outerRadius ?? 4000000;
  }
function plannedDeparture(view, ship, legs) {
    const escape = legs.findIndex(leg => leg.mode === "escape");
    if (escape >= 0) return escape === 0 ? "escaping" : "queued";
    if ((ship.layer ?? 0) !== 0 || !(ship.x * ship.vx + ship.y * ship.vy >= 0)) return null;
    // A tangential heading can have a tiny positive dot product from trig roundoff.
    const radialTolerance = Number.EPSILON * Math.hypot(ship.x, ship.y);
    const outward = leg => {
      if (leg.mode === "burn") return leg.power > 0 && ctx.finite(leg.heading) &&
        ctx.finite(leg.duration) && leg.duration > 0 &&
        ship.x * Math.cos(leg.heading) + ship.y * Math.sin(leg.heading) > radialTolerance;
      const p = leg.point;
      if (leg.mode !== "waypoint" || !p || (leg.layer ?? p.layer ?? 0) !== 0) return false;
      // A moving waypoint's epoch is leg activation, not the current boundary.
      const age = leg === legs[0] ? view.time - (ship.flightProgress?.startedAt ?? ship.flight.startedAt ?? view.time) : 0;
      const x = p.x + p.vx * age, y = p.y + p.vy * age;
      const edge = extractionRadius(view);
      if (!(Math.hypot(x, y) > edge && (x - ship.x) * ship.x + (y - ship.y) * ship.y > 0 &&
          x * p.vx + y * p.vy >= 0)) return false;
      // Even at the speed cap an active timed leg may run out before the edge.
      return leg !== legs[0] || !ctx.finite(leg.timeout) ||
        (leg.timeout - age) * (view.rules.maxSpeed ?? 600) > edge - Math.hypot(ship.x, ship.y);
    };
    const first = legs.findIndex(outward);
    if (first === -1) return null;
    // A subsequent incompatible order can cancel a departure. Examine the
    // authored suffix even if it is not itself reachable.
    const authored = ship.flight.mode === "sequence" ? ship.flight.legs : legs;
    const start = ship.flight.mode === "sequence" ? ship.flightProgress?.index ?? 0 : 0;
    if (!authored.slice(start + first + 1).every(leg => leg.mode === "coast" || outward(leg))) return null;
    return `${first === 0 ? "" : "queued-"}outward-${legs[first].mode}`;
  }
function carrierRace(view, live, departureRoutes) {
    const outerRadiusKm = extractionRadius(view);
    return live.filter(s => (s.layer ?? 0) === 0 &&
      (s.carryingRelic || s.cargoCount > 0 || ctx.captureSlots(view, s).loaded > 0) &&
      [s.x, s.y].every(ctx.finite)).map(s => {
      const radius = Math.hypot(s.x, s.y), remaining = Math.max(0, outerRadiusKm - radius);
      const outward = [s.vx, s.vy].every(ctx.finite) && radius > 0 ? (s.x * s.vx + s.y * s.vy) / radius : null;
      const legs = deps.Commands.remainingExecutableLegs(s, view.time);
      const departureStatus = plannedDeparture(view, s, legs) ?? (departureRoutes.includes(s.id) ? "coast-crossing-forecast" :
        outward > 0 && ["burn", "coast"].includes(legs[0]?.mode ?? ctx.active(s).mode) ?
          "outbound-crossing-unverified" : "no-qualifying-departure");
      return { shipId: s.id, radiusKm: r1(radius), outerRadiusKm, remainingToBoundaryKm: r1(remaining),
        outwardSpeedKmS: r1(outward), conditionalCrossingSeconds: remaining === 0 ? 0 : outward > 0 ? r1(remaining / outward) : null,
        departureStatus, escapeLegActive: departureStatus === "escaping", ...(departureStatus === "queued" ? { escapeLegQueued: true } : {}),
        note: "Conditional at current outward radial speed, not a route forecast; ignores steering, gravity and threats." };
    }).sort((a, b) => (a.conditionalCrossingSeconds ?? Infinity) - (b.conditionalCrossingSeconds ?? Infinity) ||
      a.remainingToBoundaryKm - b.remainingToBoundaryKm || a.shipId.localeCompare(b.shipId));
  }
function orbitPhaseWarning(view, live) {
    const rows = live.flatMap(ship => {
      const [flight] = deps.Commands.remainingExecutableLegs(ship, view.time);
      if (flight?.mode !== "orbit" || flight.arrivalAngle === undefined || flight.hold === "station" ||
          (ship.layer ?? 0) !== 0) return [];
      const body = view.bodies.find(b => b.id === flight.bodyId);
      if (!body || ![ship.x, ship.y, ship.vx, ship.vy, body.x, body.y, body.vx, body.vy, body.radius, body.mu].every(ctx.finite)) return [];
      const dx = ship.x - body.x, dy = ship.y - body.y, radius = Math.hypot(dx, dy);
      const targetRadius = body.radius + (flight.altitude ?? view.rules.orbitAltitude ?? 80), altitudeError = Math.abs(radius - targetRadius);
      if (!(radius > 0 && targetRadius > 0 && altitudeError <= 25)) return [];
      const circular = Math.sqrt(body.mu / targetRadius) * (flight.direction ?? 1);
      const velocityMismatch = Math.hypot(ship.vx - body.vx + dy / radius * circular, ship.vy - body.vy - dx / radius * circular);
      return velocityMismatch > 2 ? [{ shipId: ship.id, bodyId: body.id, altitudeErrorKm: r1(altitudeError),
        velocityMismatchKmS: r1(velocityMismatch) }] : [];
    });
    if (!rows.length) return null;
    const first = rows[0], count = rows.length;
    return { code: "ORBIT_PHASE_THRASHING", blocking: false, ...first, count, shipIds: rows.slice(0, 8).map(r => r.shipId),
      message: `${first.shipId} is near orbit altitude but still chasing a rotating arrival phase (${first.velocityMismatchKmS} km/s velocity mismatch).`,
      recovery: "If arrival phase is optional, reissue orbit without arrivalAngle and preview the revised leg.",
      inspect: { tool: "inspect", kind: "flight", id: first.shipId } };
  }
function squadronRollup(view, context) {
    const active = view.source.squadrons || [];
    const command = context.command ?? (context.draft?.snapshotId === ctx.snapshot(view) ?
      context.draft.input?.command : view.source.ownPending);
    const staged = command?.squadrons || [];
    if (!active.length && !staged.length) return undefined;
    return { activeCount: active.length, stagedCount: staged.length,
      ...(active.length ? { active: active.slice(0, 3).map(({ id, name, activePhase, status }) =>
        ({ id, name, phase: activePhase, ...(status?.escalationHold ? { hold: status.escalationHold.type } : {}) })) } : {}),
      ...(staged.length ? { staged: staged.slice(0, 3).map(row => ({ id: row.createId ?? row.id ?? row.squadron?.id,
        op: row.op ?? row.kind, name: row.name ?? row.squadron?.name, phase: row.phase ?? row.activePhase })) } : {}),
      inspect: { tool: "inspect", kind: "squadron" } };
  }
const md1Recovery = "Tighten watch triggers/preconditions, raise watch.decisionSeconds (15–600 s), move routine reactions to JS responses, or tune watch.reserveDecisions / watch.reserveSignals.";
function md1ExhaustedHulls(view) {
    const report = view.source?.turnReport, turn = view.turn ?? view.source?.turn;
    const dated = Number.isFinite(report?.startTime) && Number.isFinite(report?.endTime);
    return view.own.filter(ship => {
      const budget = ship.captain?.md1Budget;
      if (ship.alive === false || !ship.inventory?.some(m => m.hp > 0) ||
          !(budget?.exhausted || budget?.suppressed?.total > 0)) return false;
      const recentTurn = budget.turn === turn || budget.turn === turn - 1;
      if (!dated) return recentTurn;
      // A review at the shared endpoint belongs to the turn that authorized it.
      return Number.isFinite(budget.lastAt) && budget.lastAt >= report.startTime - 1e-8 &&
        budget.lastAt <= report.endTime + 1e-8 &&
        (budget.lastAt > report.startTime + 1e-8 || !Number.isFinite(turn) || recentTurn);
    });
  }
function md1BudgetNotices(view) {
    const hulls = md1ExhaustedHulls(view);
    const rows = hulls.slice(0, 6).map(ship => ({
      shipId: ship.id,
      ...ctx.pick(ship.captain.md1Budget, ["used", "limit", "reserve", "routineUsed", "reserveUsed", "exhausted",
        "routineExhausted", "suppressed", "reserveSignals"]),
      recovery: md1Recovery, inspect: { kind: "officers", id: ship.id, facet: "trace" },
    }));
    return { rows, total: hulls.length, omitted: hulls.length - rows.length };
  }
function commanderDecisionBrief(view, state, context = {}) {
    const live = view.own.filter(s => s.alive !== false);
    const departureRoutes = context.current?.review?.departureRoutes ?? boundaryReviewFacts(view).departureRoutes;
    const race = carrierRace(view, live, departureRoutes);
    const rows = items => ({ total: items.length, rows: items.slice(0, 3), omitted: Math.max(0, items.length - 3) });
    const blockers = live.flatMap(ship => {
      const pending = [], flight = ctx.active(ship);
      if (flight.mode === "strike") {
        const id = flight.contactId || flight.cargoId, contacts = ctx.engagementContacts(view, ship).filter(c => ctx.matchesContact(c, id));
        if (!contacts.some(c => ["track", "cargo"].includes(c.kind) && ctx.hasRangedPosition(c) &&
          (c.layer ?? 0) === (ship.layer ?? 0) && (ctx.contactAge(view, c) ?? Infinity) <= 180))
          pending.push({ shipId: ship.id, weapon: "strike", contactId: id,
            reason: contacts.some(c => c.kind === "bearing") ? "bearing-only-no-range" : "no-fresh-ranged-track",
            inspect: { tool: "inspect", kind: "flight", id: ship.id } });
      }
      const standing = ctx.laserIntents(ship);
      if (!standing.some(s => s.enabled !== false)) return pending;
      const blocker = ctx.fireBlocker(view, ship, ctx.receiverFireTargets(view, ship, standing), standing);
      return blocker ? [...pending, { shipId: ship.id, weapon: "laser", ...ctx.pick(blocker, ["reason", "contactId"]),
        inspect: { tool: "inspect", kind: "contact", ...(blocker.contactId ? { id: blocker.contactId } : {}),
          shipId: ship.id, facet: "fire-control" } }] : pending;
    }).sort((a, b) => {
      const priority = row => ["bearing-only-no-range", "no-fresh-ranged-track"].includes(row.reason) ? 0 : ctx.actionable(row.reason);
      return priority(b) - priority(a);
    });
    const rangeBlocked = blockers.filter(b => ["bearing-only-no-range", "no-fresh-ranged-track"].includes(b.reason));
    const sensors = live.filter(s => s.inventory?.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId));
    const payloads = live.filter(s => s.inventory?.some(m => m.type === "warhead" && m.hp > 0 && !m.payloadId));
    const missions = live.flatMap(ship => {
      const status = ctx.flightStatus(ship, view.time), task = deps.Commands.taskSummary(ship, view.time, view).task;
      return ["failed", "complete", "complete-coasting"].includes(status) ?
        [{ shipId: ship.id, status, task, inspect: { tool: "inspect", kind: "flight", id: ship.id } }] : [];
    });
    const securing = state.securing, samples = securing?.marginTrend?.samples;
    const sites = state.sites.rows.filter(s => !["secured", "cargo-held"].includes(s.ownTasking.status));
    const cue = rangeBlocked.find(b => sensors.some(s => s.id === b.shipId));
    const sensor = sensors.find(s => s.id === cue?.shipId) || sensors[0];
    const unranged = unrangedEvidence(view), idle = idleHullBrief(view), nearRange = state.contacts.nearOwnRangeKm;
    const ttt = timeToThreat(view, unranged, nearRange), options = unrangedOptions(view, unranged, idle);
    const rangedEnemy = ctx.fleetPicture(view).rows.filter(({ representative: c }) => c.kind === "track" && ctx.hasRangedPosition(c));
    const urgent = urgentTargetWarning(view, live.flatMap(ship => urgentTargetExclusions(view, ship)));
    const clock = ctx.objectiveClock(view, context), clockWarning = ctx.objectiveWarning(view, clock), acquisition = ctx.acquisitionSummary(view);
    const unsealed = unsealedDecision(view, context), fireWarning = underFireWithoutRange(view), acquisitionBlock = ctx.acquisitionWarning(view);
    const noiseWarning = ctx.receiverNoiseWarning(view), hardwareWarning = ctx.hardwareCapabilityWarning(view);
    const staleCues = ctx.sensorCueSummary(view, Infinity)?.rows.filter(c => c.code === "SENSOR_CUE_STALE") || [];
    const cueWarning = staleCues.length ? { ...staleCueWarning(staleCues[0], staleCues.length), [reviewSubjects]: staleCues } : null;
    const listWarning = laserListWarning(view), fuseWarning = strikeFuseWarning(view);
    const incomingThreats = payloadHypotheses(view), incoming = incomingPayloadWarning(incomingThreats);
    const payloadHints = incomingThreats.filter(r => !r.exposed.length);
    const jamWarning = ctx.jammingWarnings(view, context.command || context.draft?.input?.command || view.source.ownPending)[0];
    const terminalInput = terminalDecisionInput(view, context.draft);
    const terminalRisks = live.map(s => ctx.terminalReadiness(view, s, terminalInput.command, null, terminalInput.flightSource))
      .filter(r => r?.reasons.length);
    const terminalWarningRow = terminalRisks.length ? ctx.terminalWarning(terminalRisks[0]) : null;
    const stagnation = sensingStagnationWarning(view, context, clock);
    const objectiveHulls = new Set(live.filter(s => s.inventory?.some(m => m.type === "capture" && m.hp > 0)).map(s => s.id));
    const shieldClocks = live.map(s => ctx.shieldUrgency(view, s, context)).filter(r => r && (r.warning || r.debitRatePerSecond > 0))
      .sort((a, b) => Number(b.warning?.code === "SHIELD_EMPTY_BEFORE_INTERVENTION") -
        Number(a.warning?.code === "SHIELD_EMPTY_BEFORE_INTERVENTION") ||
        Number(objectiveHulls.has(b.shipId)) - Number(objectiveHulls.has(a.shipId)) ||
        (a.conditionalSecondsToEmpty ?? Infinity) - (b.conditionalSecondsToEmpty ?? Infinity));
    const depletionWarning = shieldClocks.find(r => r.status === "depletion-before-intervention" ||
      r.warning?.code === "SHIELD_EMPTY_BEFORE_INTERVENTION")?.warning || shieldClocks.find(r => r.warning)?.warning;
    const coverageWarning = ctx.sensorCoverageWarning(view), reserveWarning = ctx.reserveReviewWarning(view);
    const process = processWarnings(view, context.command || context.draft?.input?.command || view.source.ownPending);
    const loaded = live.filter(s => ctx.captureSlots(view, s).loaded > 0 && !departureRoutes.includes(s.id));
    const unverified = loaded.filter(s => race.some(r => r.shipId === s.id && r.departureStatus === "outbound-crossing-unverified"));
    const departure = loaded.length ? { code: "CARGO_DEPARTURE_REVIEW", blocking: false, shipIds: loaded.map(s => s.id),
      ...(unverified.length ? { outboundUnverifiedShipIds: unverified.map(s => s.id) } : {}),
      message: !unverified.length ? "Loaded cargo has no qualifying departure. Review standing orders." :
        "Loaded cargo outbound, crossing unverified. Check clearance and remaining orders." +
        (unverified.length < loaded.length ? " Other listed hulls lack a qualifying departure." : ""),
      inspect: { tool: "inspect", kind: "ship", id: loaded[0].id, facet: "departure" } } : null;
    const idleWarning = idle.count > (idle.held || 0) ? { code: "OWN_HULLS_WITHOUT_TASK", count: idle.count - (idle.held || 0),
      [reviewSubjects]: ctx.idleHulls(view).filter(row => !row.acknowledged).map(row => row.shipId),
      message: "Own hulls have no active task or deliberate reserve acknowledgement.",
      inspect: { tool: "inspect", kind: "ship" } } : null;
    const material = materialReview(view, context, state.changes.damage), blockage = ctx.captureBlockageWarning(view);
    const md1 = state.notices?.md1Budget || md1BudgetNotices(view);
    const md1Warning = md1.total ? { code: "MD1_BUDGET_EXHAUSTED", blocking: false, count: md1.total,
      shipIds: md1.rows.map(r => r.shipId), omitted: md1.omitted,
      message: `MD-1 last turn: ${md1.rows.map(r => `${r.shipId} ${r.used}/${r.limit}, suppressed ${r.suppressed?.routine || 0} routine + ${r.suppressed?.reserve || 0} reserve`).join("; ")}${md1.omitted ? `; ${md1.omitted} more hulls` : ""}.`,
      recovery: md1Recovery, inspect: md1.rows[0].inspect } : null;
    const [warning, ...also] = coalesceReviews([material, blockage && clockWarning, blockage, departure, unsealed, hardwareWarning, ownStrikeOutcome(view), depletionWarning, noiseWarning,
      fireWarning, urgent, incoming, listWarning, fuseWarning, terminalWarningRow, !blockage && clockWarning, jamWarning, cueWarning,
      orbitPhaseWarning(view, live), md1Warning, stagnation, idleWarning, acquisitionBlock, coverageWarning, reserveWarning,
      ...process, ...(context.coalesceWarnings ? ctx.reflexWarnings(view, {}, undefined, { compact: true }) : [])].filter(Boolean), context);
    const strikeReview = activeStrikeReview(view, live);
    const interventions = view.own.flatMap(ship => {
      const change = deps.CaptainOrders.lastIntervention(ship, view.source.turnReport);
      return change ? [{ shipId: ship.id, ...change }] : [];
    }).sort((a, b) => Number(b.flightOwner !== "commander") - Number(a.flightOwner !== "commander") || b.at - a.at);
    const watchReviews = live.flatMap(ship => {
      const review = ship.captain?.watchReview;
      return review?.status === "proposal" ? [{ shipId: ship.id, summary: review.summary,
        rationale: review.rationale?.slice(0, 120), inspect: { kind: "officers", id: ship.id } }] : [];
    });
    const brief = { ...(warning ? { mustSee: warning } : {}), ...(also.length ? { alsoMustSee: also } : {}),
      ...(interventions.length ? { interventions: rows(interventions) } : {}),
      ...(watchReviews.length ? { watchReviews } : {}),
      ...(strikeReview ? { activeStrikeReview: strikeReview } : {}),
      ...(clock ? { objectiveClock: ctx.pick(clock, ["level", "line", "slackSeconds", "earliestIfResumedNow", "latestResumeAt",
        "defenderLowerBound", "holdContestPast", "publicWork", "captureEligibility", "opposingDenialEligibility", "inspect"].filter(k => clock[k] !== undefined)) } : {}),
      ...(shieldClocks.length ? { urgencyTimeline: { rows: shieldClocks.slice(0, 3), omitted: Math.max(0, shieldClocks.length - 3),
        detail: { kind: "ship", facet: "crisis" }, objectiveSlackSeconds: clock?.slackSeconds ?? null } } : {}),
      window: state.window ? ctx.pick(state.window, ["requestedDuration", "agreedDuration", "actualDuration",
        "interrupted", ...earlyWindowFields]) : null,
      own: { hullsRemaining: live.length, ...ctx.pick(state.changes.damage, ["hpLost", "modulesDestroyed", "destroyedShips"]),
        window: state.changes.damage.window },
      threats: {
        picture: { groups: ctx.trackPictureGroups(view).groups.length, inspect: { kind: "contact", facet: "picture" } },
        ranged: { currentNearOwn: state.contacts.freshNearOwn, nearOwnRangeKm: nearRange,
          currentEnemy: rangedEnemy.filter(r => r.status === "current").length,
          agingEnemy: rangedEnemy.filter(r => r.status === "aging").length },
        unranged, receivedDirectedEnergyEvents: state.combat.receivedDirectedEnergyEvents,
        ...(payloadHints.length ? { payloadHints: payloadSummary(payloadHints, 1) } : {}),
        ...(ttt ? { timeToThreat: ttt } : {}),
        ...(options.length ? { options } : {}),
        changes: { ...ctx.pick(state.changes, ["status", "sinceEpoch", "reason"]),
          newRelevant: state.changes.status === "unavailable" ? null : state.changes.contacts.newRelevant.total,
          lostRelevantSupport: state.changes.status === "unavailable" ? null : state.changes.contacts.lostRelevantSupport.total },
        meaning: "Delivered hypotheses, not hulls. Current≤10s; aging≤180s. Unranged emission/fire bearings have unknown range, not absence. Lost support does not confirm removal." },
      idleHulls: idle,
      weapons: { ownFire: state.combat.ownFire, ownPulsesEmitted: state.combat.ownPulsesEmitted, currentBlockers: rows(blockers),
        ...(acquisition && !acquisitionBlock ? { acquisition } : {}),
        ...(rangeBlocked.length ? { rangeRecovery: {
          sensorHulls: sensors.slice(0, 4).map(s => s.id), omittedSensorHulls: Math.max(0, sensors.length - 4),
          options: [sensor ? ctx.sensorRecovery(view, sensor, cue?.contactId) : "No surviving operational sensor reported; inspect own modules/topology before arranging ranging support.",
            ctx.passiveRangeRecovery(view)],
          qualification: "A ranged fix still needs receiver-local delivery and acceptable age/uncertainty; physical firing gates still apply." } } : {}) },
      objective: { ...(ctx.captureGoal(view) ? { role: ctx.captureGoal(view) } : {}),
        ...(race.length ? { carrierRace: race } : {}),
        stationCapture: rows(live.map(ship => ctx.stationCaptureStatus(view, ship)).filter(Boolean).map(row => ({
          shipId: row.shipId,
          ...(row.station ? { station: ctx.pick(row.station, ["status", "requestedOffsetKm", "actualOffsetKm", "positionErrorKm"]) } : {}),
          capture: row.capture.map(c => ({ targetId: c.targetId, status: c.status,
            ...(c.geometry ? { geometryMet: c.geometry.geometryMet } : {}), slackSeconds: c.slackSeconds })),
          beamWarnings: row.beamClearance.warnings.length + row.beamClearance.omittedWarnings,
          inspect: row.inspect }))),
        sites: { ...rows(sites.map(s => ({ bodyId: s.bodyId, ...s.ownTasking, inspect: { tool: "inspect", kind: "board", id: s.bodyId, facet: "full" } }))),
          ...(state.sites.omitted ? { unassessedSites: state.sites.omitted } : {}) },
        ...(securing ? { securing: { ...ctx.pick(securing, ["bodyId", "contestActive", "marginSeconds", "conditionalEarliestSecureAt", "beforeLimit", "basis"]),
          ...(samples?.length > 1 ? { marginChangeSeconds: samples.at(-1)[1] - samples.at(-2)[1] } : {}),
          ...(securing.contestActive ? { state: "Own extractor reports interference: unfinished excavation is frozen, not progressing.",
            inspect: { tool: "inspect", kind: "board", id: securing.bodyId, facet: "full" } } : {}) } } : {}) },
      missionsNeedingReview: rows(missions),
      ...(payloads.length ? { payloads: { total: payloads.length, notInStrike: payloads.filter(s => ctx.active(s).mode !== "strike").length,
        terminalRisks: { rows: terminalRisks.slice(0, 2).map(ctx.compactReadiness), total: terminalRisks.length, omitted: Math.max(0, terminalRisks.length - 2) },
        rules: "Known bearing/home-on-jam IDs may be standing strike intent, not bearing-only homing; without usable range strike coasts/waits within timeout. Terminal arming needs range.",
        options: "draft_edit patch.flight:{mode:'strike',contactId}; or sequence with a timed coast before strike (get_rules orders). Coast cuts drive emission only; system emissions are separate." } } : {}),
      sealReview: compactSealReview(sealReview(view, context.command || context.draft?.input?.command || view.source.ownPending,
        context.draft?.valid && context.draft.snapshotId === ctx.snapshot(view) ? true : null, incomingThreats)),
      choice: "You may inspect or revise any commandable hull, or retain its orders. System-only edits preserve flight clocks. continue_orders seals unchanged intent; it does not resolve the conditions above or task idle hulls." };
    const squadrons = squadronRollup(view, context);
    if (squadrons) brief.squadrons = squadrons;
    if (!brief.weapons.currentBlockers.total) brief.weapons.currentBlockers = 0;
    if (!idle.count) brief.idleHulls = { count: 0 };
    if (brief.payloads && options.some(o => o.startsWith("Strike:"))) { delete brief.payloads.rules; delete brief.payloads.options; }
    if (!brief.missionsNeedingReview.total) delete brief.missionsNeedingReview;
    if (brief.threats.changes.status === "unavailable") brief.threats.changes = ctx.pick(brief.threats.changes, ["status", "reason"]);
    compactNumbers(brief);
    // Accepted receipt epochs are evidence, not rounded prompt geometry.
    if (state.window?.syncGridSeconds) Object.assign(brief.window, ctx.pick(state.window, fixedWakeFields));
    const strikeReceipts = ownStrikeReceiptNotice(view);
    if (strikeReceipts) {
      if (brief.mustSee) (brief.alsoMustSee ||= []).push(strikeReceipts);
      else brief.mustSee = strikeReceipts;
    }
    return brief;
  }
function decisionSituation(view, context = {}) {
      if (view.scope !== "commander" || view.source.phase === "deployment") return situation(view, context);
      const s = view.source, current = context.current || ctx.semanticSnapshot(view, context);
      const sensorCues = !context.coalesceWarnings && ctx.sensorCueSummary(view);
      const degradedCoverage = captainHardwareAdvisory(view, context);
      const previous = context.baseline;
      const compared = !!previous && previous.schemaVersion === 2 && !!previous.omitted &&
        Array.isArray(previous.ships) && Array.isArray(previous.contacts) &&
        JSON.stringify(previous.identity) === JSON.stringify(current.identity) && previous.epoch <= current.epoch;
      const rows = (items, limit = 6) => ({ rows: items.slice(0, limit), total: items.length, omitted: Math.max(0, items.length - limit) });
      const beforeShips = new Map((compared ? previous.ships : []).map(ship => [ship.id, ship]));
      const flightChanges = compared ? current.ships.flatMap(ship => {
        const before = beforeShips.get(ship.id)?.state, after = ship.state;
        return !before || JSON.stringify([before.status, before.legIndex, before.failure]) !==
          JSON.stringify([after.status, after.legIndex, after.failure]) ?
          [{ shipId: ship.id, before: before ? ctx.pick(before, ["status", "legIndex"]) : null,
            after: ctx.pick(after, ["status", "legIndex", "failure"]), inspect: { kind: "flight", id: ship.id } }] : [];
      }) : [];
      const capture = view.own.flatMap(ship => ctx.decisionCaptureRows(view, ship).map(task => {
        const old = compared ? beforeShips.get(ship.id)?.captures?.find(c => c.id === task.id) : null;
        return { ...task, delta: old ? Object.fromEntries(["excavation", "coupling"].filter(k => ctx.finite(old[k]) && ctx.finite(task[k]))
          .map(k => [k, task[k] - old[k]])) : null };
      }));
      const nearRange = view.rules.engagementRange ?? 2000;
      const relevant = (row, snapshot) => {
        const age = snapshot.epoch - row.measurementEpoch;
        const proximity = ctx.contactProximity(snapshot.ships.map(ship => ({ id: ship.id, ...ship.pose })), row.state, snapshot.epoch);
        return age >= 0 && age <= 10;
      };
      const beforeContacts = new Map((compared ? previous.contacts : []).map(c => [c.id, c]));
      const nowContacts = new Map(current.contacts.map(c => [c.id, c]));
      const newContacts = compared ? current.contacts.filter(c => !beforeContacts.has(c.id) && relevant(c, current)) : [];
      const lostSupport = compared ? previous.contacts.filter(c => relevant(c, previous) &&
        (!nowContacts.has(c.id) || !relevant(nowContacts.get(c.id), current))) : [];
      const contactChange = (item, state) => ({ id: item.contactId, ...ctx.pick(item.state, ["kind", "layer"]),
        proximity: ctx.contactProximity(state.ships.map(ship => ({ id: ship.id, ...ship.pose })), item.state, state.epoch),
        inspect: { kind: "contact", id: item.contactId, ...(item.receiverId ? { shipId: item.receiverId } : {}), facet: "full" } });
      const picture = ctx.fleetPicture(view);
      const ranked = picture.rows.map(group => ({ group,
        proximity: ctx.contactProximity(view.own, group.representative, view.time) }))
        .sort((a, b) => Number(b.group.status === "current" && b.proximity?.rangeKm <= nearRange) -
          Number(a.group.status === "current" && a.proximity?.rangeKm <= nearRange) ||
          Number(b.group.status === "current") - Number(a.group.status === "current") ||
          (a.proximity?.rangeKm ?? Infinity) - (b.proximity?.rangeKm ?? Infinity) ||
          (a.group.evidenceAge ?? Infinity) - (b.group.evidenceAge ?? Infinity) || a.group.id.localeCompare(b.group.id));
      const damage = ownDamageSummary(view), combat = combatSummary(view), rollout = rolloutExplanation(view);
      const damageRows = damage.ships.map(row => ({ ...ctx.pick(row, ["shipId", "status", "hpLost", "modulesDestroyed", "firstAt", "lastAt"]),
        inspect: row.inspect }));
      const order = ctx.orderStatus(view, context.command || s.ownPending || {});
      const coverage = deps.Commands.orderCoverage(view.own, context.command || s.ownPending || {}, view.time, [], view);
      const warnings = ctx.shieldFireWarnings(view);
      const result = { ...(outcomeSummary(s) ? { result: outcomeSummary(s) } : {}),
        schema: "commander-decision/1", snapshotId: ctx.snapshot(view), phase: s.phase, turn: s.turn, epoch: view.time,
        ...ctx.cargoBrief(view, context),
        ...(s.wakeRules ? { wakes: WakeRules.counts(s.wakeRules) } : {}),
        ...(lossesSinceBoundary(view, damage) ? { lossesSinceBoundary: lossesSinceBoundary(view, damage) } : {}),
        changes: { status: compared ? current.snapshotId === previous.snapshotId ? "same-snapshot" : "compared" : "unavailable",
          sinceEpoch: compared ? previous.epoch : null,
          reason: compared ? null : context.baselineStatus?.reason ||
            (previous ? previous.epoch > current.epoch ? "out-of-order" : "scope-or-schema-mismatch" : "first-publication"),
          damage: { ...ctx.pick(damage, ["window", "hpLost", "modulesDestroyed", "destroyedShips"]), inspect: damage.inspect },
          digest: ctx.changeDigest(ctx.changes(current, previous, context), 3),
          coverage: { currentOmitted: current.omitted, baselineOmitted: compared ? previous.omitted : null },
          flight: rows(flightChanges), capture: rows(capture),
          contacts: { newRelevant: rows(newContacts.map(c => contactChange(c, current)), 3),
            lostRelevantSupport: rows(lostSupport.map(c => contactChange(c, previous)), 3),
            interpretation: compared && (current.omitted.contacts || previous.omitted.contacts) ?
              "Partial retained indexes: new/lost means index membership only; prior state of omitted rows is unknown." :
              "Delivered hypotheses, not ships. Lost support is not destruction or known signal cessation." },
          inspect: { kind: "changes", facet: "full" } },
        ...(rollout ? { window: { ...ctx.pick(rollout, ["requestedDuration", "agreedDuration", "actualDuration",
          "shortenedByAgreement", "interrupted", "continuationStopped", "minimumCommanderWindow", "deferred", "omittedDeferred", "meaning",
          ...fixedWakeFields, ...earlyWindowFields]),
          causes: rollout.causes.map(c => ctx.pick(c, ["reason", "message", "shipId", "bodyId", "contactId", "at", "code"])),
          omittedCauses: rollout.omittedCauses } } : {}),
        commit: { submitted: !!s.submitted, resolving: !!s.resolving },
        ...(sensorCues ? { sensorCues } : {}),
        ...(captainCoverage(view, context.command, context.baseline) ? { captainCoverage: captainCoverage(view, context.command, context.baseline) } : {}),
        captains: rows(view.own.map(ship => {
          const status = captainStatus(view, ship, context.command), attention = captainAttention(ship, view);
          return { shipId: ship.id, ...ctx.pick(status, ["briefing", "preset", "installed", "installedAt", "compile", "drafted", "notices", "policy", "doctrines"]),
            ...(attention ? { attention } : {}),
            ...(status.responses?.length ? { responses: status.responses } : {}),
            inspect: { kind: "officers", id: ship.id, facet: "effective-orders" } };
        }), 12),
        ...ctx.pick(s, ["decisionCadence", "commandLimits", "timeLimit", "timeRemaining", "clock", "ownLosses"]),
        score: s.objectives ?? null,
        ...(ctx.securingProgress(view) ? { securing: ctx.securingProgress(view) } : {}),
        orderCoverage: { total: coverage.total, addressed: coverage.addressed, awaitingCount: coverage.unaddressed.length,
          ...(coverage.postReconfiguration ? { postReconfiguration: coverage.postReconfiguration } : {}),
          unaddressed: coverage.unaddressed.slice(0, 32).map(r => r.shipId), idleCount: coverage.idle.length,
          idleContinuedCount: coverage.idleContinued.length, activeContinuedCount: coverage.activeContinued.length,
          idleContinued: coverage.idleContinued.slice(0, 4), activeContinued: coverage.activeContinued.slice(0, 4).map(r => ({ shipId: r.shipId })),
          omitted: { unaddressed: Math.max(0, coverage.unaddressed.length - 32),
            idleContinued: Math.max(0, coverage.idleContinued.length - 4), activeContinued: Math.max(0, coverage.activeContinued.length - 4) } },
        orderStatus: { ...order, rows: order.rows.slice(0, 32), omitted: Math.max(0, order.total - 32),
          omittedIdle: order.rows.slice(32).filter(r => ["idle", "no-order"].includes(r[1])).length },
        sites: rows(view.publicRelicSites.map(site => {
          const row = ctx.siteRow(view, site);
          return { bodyId: site.bodyId, ownTasking: row.ownTasking, occupancy: "unknown", inspect: { kind: "board", id: site.bodyId, facet: "full" } };
        })),
        contacts: { ...picture.counts, nearOwnRangeKm: nearRange,
          freshNearOwn: ranked.filter(r => r.group.status === "current" && r.proximity?.rangeKm <= nearRange).length,
          freshRangedAssociated: picture.rows.filter(({ status, representative: c }) =>
            status === "current" && c.kind === "track" && ctx.hasRangedPosition(c)).length,
          ...(() => {
            const near = [...new Set(ranked.filter(r => r.group.status === "current" && r.proximity?.rangeKm <= nearRange)
              .map(r => r.proximity.shipId))].filter(id => !watchActive(view.own.find(s => s.id === id)?.captain?.program?.watch)).sort();
            return near.length && view.scope === "commander" ? { nearUnwatched: { shipIds: near.slice(0, 6), omitted: Math.max(0, near.length - 6),
              hint: "No captain watch on these hulls; reactions faster than the commander window need set_captain_orders (rules officers)." } } : {};
          })(),
          ...rows(ranked.filter(r => ["current", "aging"].includes(r.group.status)).map(({ group, proximity }) => {
            const c = group.representative, crossFix = ctx.projectedCrossFix(c);
            return { id: group.id, kind: c.kind, layer: c.layer, evidenceAge: group.evidenceAge,
              status: group.status, measurementEpoch: ctx.measurementEpoch(c),
              weaponEvidence: group.weaponEvidence.slice(0, 4).map(e => ctx.pick(e,
                ["shipId", "contactId", "designationEligible", "observations", "requiredObservations", "missing", "blocker", "alongRangedTrack"])),
              omittedWeaponReceivers: Math.max(0, group.weaponEvidence.length - 4), proximity,
              uncertaintyKm: c.positionSigma ?? null, ...(crossFix ? { crossFix, provenance: c.provenance } : {}),
              inspect: { kind: "contact", id: group.id, facet: "full" } };
          }), 3),
          currentWindowSeconds: 10, staleAfterSeconds: 180,
          meaning: "Current ≤10 s; aging >10–180 s, not current. Grouped delivered reports, not enemy ships; CV ranges are estimates, bearing ranges unknown.",
          inspect: { kind: "contact" }, exact: { kind: "contact", facet: "full" }, history: { kind: "contact", facet: "history" } },
        combat: { ...ctx.pick(combat, ["ownFire", "window", "ownPulsesEmitted", "fireStatus", "engagement",
          "ownHpLost", "ownModulesDestroyed", "ownDestroyedHulls", "receivedDirectedEnergyEvents", "shieldAbsorptionEvents", "enemyHitReceipts",
          "targetEffectMeaning", "targetEffectColumns", "shieldCounterNote"]),
          hulls: combat.hulls, omittedHulls: combat.omittedHulls,
          ...(combat.shields ? { shields: combat.shields } : {}),
          inspect: { kind: "ship", facet: "fire-control" } },
        notices: { ...ctx.pick(s, ["transitionFailure", "urgent", "alerts"]), idleOutbound: ctx.idleOutbound(view), noEffectiveOrders: ctx.noEffectiveOrders(view), driftingOrders: ctx.driftWarnings(view),
          ...(degradedCoverage ? { captainCoverage: degradedCoverage } : {}),
          friendlyOcclusion: ctx.friendlyOcclusion(view), surfaceOverrides: ctx.surfaceOverrides(view),
          flightRecovery: rows(view.own.filter(ship => ship.alive !== false && ship.inventory?.some(m => m.hp > 0) && ship.captain?.flightRecovery).map(ship => ({
            shipId: ship.id, ...ship.captain.flightRecovery, inspect: { kind: "flight", id: ship.id } }))),
          ...(ctx.sectorObstructionSummary(view) ? { beamLanes: ctx.sectorObstructionSummary(view) } : {}),
          ownDamage: { ...ctx.pick(damage, ["hpLost", "modulesDestroyed", "destroyedShips"]), rows: damageRows,
            total: damage.affectedShips, omitted: damage.omittedShips,
            inspect: { kind: "events", facet: "groups", snapshotId: ctx.snapshot(view) } },
          fireWarnings: warnings.slice(0, 6), omittedFireWarnings: Math.max(0, warnings.length - 6),
          officerAttention: rows(officerFailures(view)),
          ...(view.own.some(ship => ship.doctrineState?.error || ship.captain?.doctrineState?.error) ? { doctrineErrors: rows(view.own.flatMap(ship => {
            const error = ship.doctrineState?.error || ship.captain?.doctrineState?.error;
            return error ? [{ ...error, shipId: ship.id }] : [];
          })) } : {}),
          wakeBudget: rows(view.own.filter(ship => ship.alive !== false && ship.inventory?.some(m => m.hp > 0) &&
            ship.officerRouting?.modelEnabled && ship.captain?.wakeBudget &&
            (ship.captain.coalescedWake || ship.captain.wakeBudget.urgent.remaining === 0)).map(ship => ({
              shipId: ship.id, ...ship.captain.wakeBudget,
              recovery: "Standing orders and reflexes continue. Inspect the queued event; change commander orders or prepare a deterministic response if needed.",
              inspect: { kind: "officers", id: ship.id, facet: "trace" } }))),
          md1Budget: md1BudgetNotices(view),
          captainActivity: (trace => ({ ...(trace.summary ? { summary: trace.summary } : {}), ...rows(trace.rows, 6) }))(captainTrace(view, Infinity)),
          flightFailures: rows(view.own.filter(ship => ship.flightProgress?.failure).map(ship => ({
            shipId: ship.id, ...ctx.pick(ship.flightProgress.failure, ["code", "legIndex", "message", "recovery", "limiting"]),
            inspect: { kind: "flight", id: ship.id, facet: "full" } }))) },
        details: { board: { kind: "board", facet: "full" }, ships: { kind: "ship" },
          events: { kind: "events", facet: "groups", snapshotId: ctx.snapshot(view) },
          meaning: "Inspect for exact missions, contacts and evidence; follow cursors/lossless result pages. No evidence is deleted." } };
      for (const row of result.notices.friendlyOcclusion.rows || []) {
        row.recovery = `Move ${row.shooterId} or ${row.blockerId} laterally ≥${row.lateralNeededKm ?? "forecasted"} km; preview laneClearance. Optional clear-fire-lane on a non-capturing hull.`;
        row.inspect = { kind: "ship", id: row.shooterId, facet: "fire-control" };
      }
      for (const row of result.combat.hulls || []) {
        delete row.aliases; delete row.effectEvidence; delete row.spent;
        if (row.recovery) row.recovery = result.notices.friendlyOcclusion.rows.find(r => r.shooterId === row.shipId)?.recovery || row.recovery;
      }
      if (s.phase === "planning") result.decisionBrief = commanderDecisionBrief(view, result, { ...context, current });
      if (result.combat.shields) { delete result.combat.shields.columns; delete result.combat.shields.meaning; }
      const collections = [result.contacts, result.captains, result.changes.contacts.newRelevant, result.changes.contacts.lostRelevantSupport,
        result.changes.flight, result.changes.capture, result.notices.ownDamage, result.notices.flightFailures, result.notices.captainActivity];
      while (ctx.bytes(result) > 12000) {
        const process = [result.decisionBrief?.mustSee, ...(result.decisionBrief?.alsoMustSee || [])]
          .find(w => ["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW"].includes(w?.code) && (w.recovery || w.message));
        if (process) {
          delete process.recovery; delete process.message;
          continue;
        }
        const stations = result.decisionBrief?.objective.stationCapture;
        if (stations?.rows.length > 1) { stations.rows.pop(); stations.omitted++; continue; }
        const collection = collections.find(c => c.rows.length > 1);
        if (collection) { collection.rows.pop(); collection.omitted++; continue; }
        const advisory = [result.decisionBrief?.mustSee, ...(result.decisionBrief?.alsoMustSee || [])]
          .find(w => ctx.advisoryRecovery[w?.code] && (w.shipIds || w.recovery?.length > ctx.shortRecovery(w).length));
        if (advisory) {
          for (const k of ["shipIds", "staleTasks", "omittedShips"]) delete advisory[k];
          if (advisory.recovery?.length > ctx.shortRecovery(advisory).length) advisory.recovery = ctx.shortRecovery(advisory);
          continue;
        }
        if (result.orderStatus.rows.length > 1) {
          const row = result.orderStatus.rows.pop();
          result.orderStatus.omitted++;
          if (["idle", "no-order"].includes(row[1])) result.orderStatus.omittedIdle++;
          continue;
        }
        if (result.combat.hulls.length > 1) { result.combat.hulls.pop(); result.combat.omittedHulls++; continue; }
        if (result.combat.shields?.hulls.length > 1) { result.combat.shields.hulls.pop(); result.combat.shields.omittedHulls++; continue; }
        if (result.notices.fireWarnings.length > 1) { result.notices.fireWarnings.pop(); result.notices.omittedFireWarnings++; continue; }
        break;
      }
      if (s.phase !== "complete") {
        result.ownHulls = ctx.ownHullDecisions(view, context.command || s.ownPending || {});
        delete result.orderStatus;
        delete result.captains;
        delete result.orderCoverage.idleContinued;
        delete result.orderCoverage.activeContinued;
        if (result.captainCoverage) delete result.captainCoverage.reflexExample;
        for (const [key, value] of Object.entries(result.notices))
          if (value && typeof value === "object" && !value.captainFailures?.length && !value.heldIdle?.count && !value.held &&
              (value.count === 0 || value.total === 0))
            delete result.notices[key];
      }
      return result;
    }
function decisionBriefing(view, context = {}) {
      if (view.scope !== "commander" || view.source.phase === "deployment") return ctx.briefing(view, context);
      const state = decisionSituation(view, context);
      const decisionBrief = state.decisionBrief;
      delete state.decisionBrief;
      const trim = (collection, limit) => {
        if (!collection) return;
        const removed = Math.max(0, collection.rows.length - limit);
        collection.rows.length -= removed; collection.omitted += removed;
      };
      trim(state.contacts, 2);
      trim(state.changes.contacts.newRelevant, 1); trim(state.changes.contacts.lostRelevantSupport, 1);
      for (const collection of [state.changes.flight, state.changes.capture, state.notices.ownDamage, state.notices.flightFailures])
        trim(collection, 3);
      state.combat.omittedHulls += Math.max(0, state.combat.hulls.length - 3);
      state.combat.hulls = state.combat.hulls.slice(0, 3);
      if (state.combat.shields) {
        state.combat.shields.omittedHulls += Math.max(0, state.combat.shields.hulls.length - 3);
        state.combat.shields.hulls = state.combat.shields.hulls.slice(0, 3);
      }
      state.orderCoverage = ctx.pick(state.orderCoverage, ["total", "awaitingCount", "unaddressed", "idleCount", "idleContinuedCount"]);
      if (context.initialDecision === false && decisionBrief) {
        const terse = w => ctx.advisoryRecovery[w?.code] ? { code: w.code, blocking: false,
          ...ctx.pick(w, ["count", "shipIds", "omitted", "omittedShips"]),
          inspect: { kind: "board", facet: "briefing" } } : w;
        if (decisionBrief.mustSee) decisionBrief.mustSee = terse(decisionBrief.mustSee);
        if (decisionBrief.alsoMustSee) decisionBrief.alsoMustSee = decisionBrief.alsoMustSee.map(terse);
      }
      if (state.window) {
        const deferred = state.window.deferred || [], key = row => JSON.stringify([row.reason, row.shipId, row.bodyId, row.contactId, row.at]);
        state.window.omittedDeferred = (state.window.omittedDeferred || 0) + Math.max(0, deferred.length - 3);
        state.window.deferred = deferred.slice(0, 3).map(row => ctx.pick(row, ["reason", "shipId", "bodyId", "contactId", "at", "code"]));
        // One explanation per reason; causes already listed as deferred rows are not repeated.
        const listed = new Set(state.window.deferred.map(key)), messages = {};
        for (const cause of state.window.causes) if (cause.message && !messages[cause.reason]) messages[cause.reason] = cause.message;
        const causes = state.window.causes.filter(c => !listed.has(key(c))).map(c => { const row = { ...c }; delete row.message; return row; });
        state.window.omittedCauses = (state.window.omittedCauses || 0) + Math.max(0, causes.length - 3);
        state.window.causes = causes.slice(0, 3);
        if (Object.keys(messages).length) state.window.reasons = messages;
        delete state.window.recovery;
        state.window.exact = { tool: "inspect", kind: "events", facet: "report" };
      }
      for (const collection of [state.contacts, state.changes.contacts.newRelevant, state.changes.contacts.lostRelevantSupport,
        state.changes.flight, state.changes.capture]) for (const row of collection.rows) delete row.inspect;
      // The brief already carries these; the prompt keeps one copy plus inspect pointers.
      for (const row of state.contacts.rows) {
        const evidence = row.weaponEvidence;
        row.weaponReceivers = { eligible: evidence.filter(e => e.designationEligible === true).map(e => e.shipId),
          blocked: evidence.filter(e => e.designationEligible !== true).map(e => [e.shipId, e.blocker ?? e.missing?.[0] ?? null]),
          omitted: row.omittedWeaponReceivers };
        delete row.weaponEvidence; delete row.omittedWeaponReceivers;
      }
      delete state.lossesSinceBoundary;
      if (decisionBrief?.objective.securing) delete state.securing;
      if (decisionBrief) delete state.sites;
      state.changes.damage = { inspect: state.changes.damage.inspect };
      const empty = c => c && typeof c === "object" && (c.total === 0 || c.count === 0 && !c.heldIdle) && !c.rows?.length;
      for (const k of ["flight", "capture"]) if (empty(state.changes[k])) delete state.changes[k];
      for (const k of ["newRelevant", "lostRelevantSupport"]) if (empty(state.changes.contacts[k])) delete state.changes.contacts[k];
      for (const k of ["ownHpLost", "ownModulesDestroyed", "ownDestroyedHulls"]) delete state.combat[k];
      if (state.combat.fireStatus) {
        const fire = state.combat.fireStatus;
        delete fire.window; delete fire.pulsesEmitted;
        if (fire.fired) fire.fired = fire.fired.map(r => [r.shipId, r.pulses]);
        for (const key of ["noEligibleTarget", "noEligibleTargetScope", "windowRejection", "windowRejectionScope", "recovery"])
          delete fire[key];
      }
      for (const hull of state.combat.hulls) for (const key of ["windowRejection", "windowRejectionScope", "windowBlocker",
        "targetsEligible", "otherBlockReasons", "ownShieldBlocking", "occluders", "friendlyObstruction", "recovery"])
        delete hull[key];
      const notices = state.notices;
      for (const k of ["hpLost", "modulesDestroyed", "destroyedShips"]) if (notices.ownDamage) delete notices.ownDamage[k];
      if (decisionBrief && !notices.noEffectiveOrders?.captainFailures) delete notices.noEffectiveOrders;
      for (const row of notices.captainActivity?.rows || []) if (row.fired?.length > 2) {
        row.omitted = (row.omitted || 0) + row.fired.length - 2; row.fired = row.fired.slice(0, 2);
      }
      for (const row of notices.captainActivity?.rows || []) if (row.owners) {
        row.owners = row.owners.filter(line => / · (triggers|reset) /.test(line)).slice(0, 3);
        if (!row.owners.length) delete row.owners;
      }
      for (const [k, v] of Object.entries(notices)) if (v === null || v === undefined || empty(v) ||
        Array.isArray(v) && !v.length || k === "omittedFireWarnings" && !v) delete notices[k];
      delete state.combat.hitConfirmation;
      for (const k of ["meaning", "exact", "history", "nearOwnRangeKm"]) delete state.contacts[k];
      if (state.combat.fireStatus) delete state.combat.fireStatus.hitConfirmation;
      // Pointers at this snapshot need no repeated snapshotId; exact event-group history still carries it.
      const current = state.snapshotId;
      (function strip(value) {
        if (!value || typeof value !== "object") return;
        if (!Array.isArray(value) && value.snapshotId === current && value.kind && !(value.kind === "events" && value.id)) delete value.snapshotId;
        for (const child of Object.values(value)) strip(child);
      })(state);
      if (state.window && decisionBrief) for (const k of ["requestedDuration", "agreedDuration", "actualDuration"]) delete state.window[k];
      if (state.changes.status === "unavailable") { delete state.changes.coverage; delete state.changes.contacts.interpretation; }
      if (!Object.keys(state.changes.contacts).length) delete state.changes.contacts;
      if (decisionBrief) delete state.combat.window;
      if (state.combat.shields) delete state.combat.shields.window;
      if (!context.initialDecision && state.captainCoverage) delete state.captainCoverage.reflexExample;
      (function zeros(value) {
        if (!value || typeof value !== "object") return;
        if (!Array.isArray(value)) for (const [k, v] of Object.entries(value))
          if (/^omitted/.test(k) && v === 0 || v === false && ["shortenedByAgreement", "continuationStopped"].includes(k)) delete value[k];
        for (const child of Object.values(value)) zeros(child);
      })(state);
      compactNumbers(state);
      state.details = { tool: "situation", full: { tool: "inspect", kind: "board", facet: "full" },
        exactEvidence: { tool: "inspect", kind: "contact", facet: "full" } };
      return { role: "fleet commander", decisionBrief, ...(lossesSinceBoundary(view) ? { lossesSinceBoundary: lossesSinceBoundary(view) } : {}), state,
        ...(context.initialDecision ? { reviewQuestion: ctx.planningQuestion, lifecycle: ctx.orderLifecycle } : {}) };
    }
function decisionTurnBrief(view, context = {}) {
    if (view.scope !== "commander" || view.source.phase !== "planning") return ctx.briefing(view, context);
    const { decisionBrief: board, mobileCargo } = decisionSituation(view, { ...context, coalesceWarnings: true }), s = view.source;
    const inspect = (id, facet = "full", kind = "ship") => ({ tool: "inspect", kind, ...(id ? { id } : {}), facet });
    const warnings = [board.mustSee, ...(board.alsoMustSee || [])].filter(Boolean).map(w => {
      if (w.correctiveCall || w.code === "MATERIAL_CHANGE_REVIEW" || w.code === "OWN_STRIKE_RECEIPTS") return w;
      if (w.code === "OWN_HULLS_WITHOUT_TASK") return { code: w.code, count: w.count, inspect: { kind: "ship" } };
      if (["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW"].includes(w.code))
        return { code: w.code, count: w.count, inspect: { kind: "board", facet: "briefing" } };
      return { ...w, inspect: w.inspect || inspect(w.shipId, w.shipId ? "full" : "briefing", w.shipId ? "ship" : "board") };
    });
    const surviving = view.own.filter(s => s.alive);
    const unpowered = surviving.filter(lostStrikePropulsion).map(s => s.id).sort();
    const report = s.turnReport, start = report?.startTime, end = report?.endTime ?? view.time;
    const doctrineLogs = doctrineNotices(report), squadronNotices = ctx.squadronBlockNotices(report);
    const damageTypes = ["combat-damage", "combat-module-destroyed", "combat-kill", "drive-burnout"];
    const lostModules = new Set(), affectedHulls = new Set();
    for (const loss of report?.hardwareLoss || []) {
      lostModules.add(loss.moduleId);
      affectedHulls.add(loss.shipIdAtStart);
    }
    if (report && !Array.isArray(report.hardwareLoss) && ctx.finite(start))
      for (const { event } of ctx.eventRecords(view)) {
        const at = event.at ?? event.time;
        if (at > start && at <= end && damageTypes.includes(event.type)) affectedHulls.add(event.shipId ?? event.ownBodyId);
      }
    const damaged = (report ? view.own : surviving).filter(ship => {
      if (!report) return ship.inventory?.some(m => m.hp <= 0 ||
        ctx.finite(m.maxHp) && m.hp < m.maxHp || ctx.finite(m.burnedOutAt));
      const counts = report.ships?.[ship.id]?.counts;
      return affectedHulls.has(ship.id) || damageTypes.some(type => counts?.[type] > 0) ||
        ship.inventory?.some(m => lostModules.has(m.id) || m.burnedOutAt > start && m.burnedOutAt <= end);
    });
    const affected = new Set([...damaged.map(ship => ship.id), ...unpowered]);
    if (affected.size) {
      const shipIds = unpowered.slice(0, 4);
      warnings.splice(board.mustSee?.code === "CARGO_DEPARTURE_REVIEW" ? 1 : 0, 0,
        { code: "OWN_DAMAGED_HARDWARE", ...(shipIds.length ? {
          message: "These hulls still have live warheads but cannot take a new powered strike: all drives lost.",
          newPoweredStrikeUnavailable: { shipIds, omittedHulls: unpowered.length - shipIds.length },
        } : {}), shipIds: [...affected], inspect: inspect(shipIds[0] ?? damaged[0].id, "resources") });
    }
    const failed = surviving.filter(s => ["failed", "stale", "invalid"].includes(s.flightProgress?.status)).map(s => s.id);
    if (failed.length) warnings.push({ code: "OWN_ORDERS_NEED_REVIEW", shipIds: failed, inspect: inspect(failed[0], "full", "flight") });
    if (s.transitionFailure) warnings.push({
      code: s.transitionFailure.code || "TRANSITION_FAILED", blocking: true,
      ...ctx.pick(s.transitionFailure, ["message", "recovery"]), inspect: inspect(null, "report", "events") });
    const priority = w => w.code === "MATERIAL_CHANGE_REVIEW" ? -1 : w.code === "CARGO_DEPARTURE_REVIEW" ? 0 :
      /HARDWARE|DAMAGE|CAPABILITY|OWN_STRIKE_(OUTCOME|RECEIPTS)/.test(w.code) ? 1 :
      /THREAT|UNDER_FIRE|PAYLOAD|SHIELD|NOISE|SECURING|CAPTURE_BLOCKED/.test(w.code) ? 2 :
      w.blocking || /FAIL|STALE|INVALID|ORDERS_NEED_REVIEW|DECISION_NOT_SEALED/.test(w.code) ? 3 : w.code === "OWN_HULLS_WITHOUT_TASK" ? 4 : 5;
    warnings.sort((a, b) => priority(a) - priority(b));
    const clock = s.planningClock;
    if (!s.submitted && !s.resolving && !clock?.flagFall &&
        (clock?.lowBank || ctx.finite(clock?.remainingSeconds) && clock.remainingSeconds <= 60))
      warnings.unshift({ code: "LOW_PLANNING_CLOCK", remainingSeconds: clock.remainingSeconds,
        correctiveCall: context.draft && !context.draft.stale && context.draft.snapshotId === ctx.snapshot(view) ?
          { tool: context.draft.valid ? "seal_draft" : "validate_draft",
            arguments: { draftId: context.draft.id, snapshotId: ctx.snapshot(view) } } :
          { tool: "continue_orders", arguments: { snapshotId: ctx.snapshot(view),
            ...(board.mustSee?.code === "MATERIAL_CHANGE_REVIEW" && s.hypotheses?.length ? { hypothesesStill: true } : {}) } },
        recovery: "Validate current edits, then seal if valid. Seal an already validated current draft; otherwise continue standing orders." });
    const threats = Object.fromEntries(Object.entries(ctx.pick(board.threats, ["ranged", "unranged", "changes", "timeToThreat", "payloadHints"]))
      .filter(([key, value]) => value !== 0 && value !== null && value?.count !== 0 &&
        !(key === "changes" && value.status === "unavailable" && value.reason === "first-publication")));
    const newEvidenceSince = s.hypotheses?.length ? threats.changes : null;
    if (newEvidenceSince) delete threats.changes;
    if (!threats.ranged?.currentEnemy && !threats.ranged?.agingEnemy && !threats.ranged?.currentNearOwn)
      delete threats.ranged;
    if (threats.changes?.status === "compared" && !threats.changes.newRelevant && !threats.changes.lostRelevantSupport)
      delete threats.changes;
    return { schema: "commander-turn/1", role: "fleet commander", rulesVersion: view.rules.version,
      snapshotId: ctx.snapshot(view), epoch: view.time, turn: s.turn, phase: s.phase,
      decisionBrief: { ...(s.hypotheses?.length ? { hypotheses: s.hypotheses, ...(newEvidenceSince ? { newEvidenceSince } : {}) } : {}),
        ...(!board.window && s.commandLimits?.syncGridSeconds ? { cadence: fixedCadence(view) } : {}),
        ...(s.wakeRules ? { wakeRules: "Inspect kind:wakes; orders.wakeRules changes your mid-window triggers, not sync notices." } : {}),
        ...(warnings.length ? { mustSee: warnings[0] } : {}), exceptions: warnings.slice(1),
        ...(board.interventions ? { interventions: board.interventions } : {}),
        ...(board.watchReviews ? { watchReviews: board.watchReviews } : {}),
        ...(board.activeStrikeReview ? { activeStrikeReview: board.activeStrikeReview } : {}),
        ...(board.squadrons ? { squadrons: board.squadrons } : {}),
        ...(mobileCargo ? { mobileCargo } : {}),
        ...(Object.keys(threats).length ? { threats } : {}),
        commitment: { status: context.pendingMutation ? "receipt-uncertain" : s.resolving ? "resolving" : s.submitted ? "sealed" : "unsealed",
          ...(s.planningClock ? { clock: ctx.pick(s.planningClock, ["remainingSeconds", "incrementSeconds", "state", "flagFall"]) } : {}),
          ...(context.draft ? { draftId: context.draft.id, revision: context.draft.revision, valid: context.draft.valid && context.draft.snapshotId === ctx.snapshot(view),
            stale: context.draft.snapshotId !== ctx.snapshot(view) } : {}),
          next: context.pendingMutation ? { tool: "recovery_status" } : s.submitted || s.resolving ? { tool: "situation" } :
            context.draft?.snapshotId === ctx.snapshot(view) ?
            { tool: context.draft.valid ? "seal_draft" : "validate_draft", draftId: context.draft.id, snapshotId: ctx.snapshot(view) } :
            { tool: "orders", snapshotId: ctx.snapshot(view) },
          atomicCommit: { tool: "orders" } },
        overview: ctx.compactOverview(ctx.strategicOverview(view, context)),
        tasks: ctx.ownHullDecisions(view),
        ...(board.objective.carrierRace ? { objective: { carrierRace: board.objective.carrierRace } } : {}),
        ...(board.objectiveClock ? { objectiveClock: board.objectiveClock } : {}) },
      history: { ...(board.window ? { window: board.window } : {}),
        ...(board.threats.receivedDirectedEnergyEvents ? { receivedDirectedEnergyEvents: board.threats.receivedDirectedEnergyEvents } : {}),
        ...(board.weapons.ownPulsesEmitted > 0 ? { ownPulsesEmitted: board.weapons.ownPulsesEmitted,
          ownFire: { kind: "board", facet: "briefing" } } : {}),
        ...(doctrineLogs ? { doctrineLogs } : {}),
        ...(squadronNotices ? { squadronNotices } : {}),
        inspect: inspect(null, "report", "events") } };
  }
function savedPreviewStatus(view, draft, preview, shipId) {
    if (!preview) return { status: "absent", automaticForecast: false };
    const status = preview.snapshotId !== ctx.snapshot(view) ? "stale-boundary" :
      preview.draftHash !== draft?.hash ? "stale-draft" :
      preview.alternatives?.length ? "alternatives-only" :
      preview.scope !== "draft-command" ? "counterfactual-or-unknown-scope" :
      shipId && !preview.shipIds?.includes(shipId) ? "outside-preview-scope" : "compatible";
    return { ...preview, status, automaticForecast: false,
      inspect: { tool: "inspect_preview", previewId: preview.previewId, facet: "coordination" } };
  }
function commitmentLedger(view, draft, context = {}) {
    const command = draft.input.command || {};
    const patternShipIds = command.patternStrike ? draft.strikeShipIds :
      command.patternDetach ? draft.sortieShipIds : undefined;
    const coverage = deps.Commands.orderCoverage(view.own, command, view.time, patternShipIds, view);
    const sealed = view.source.submitted || view.source.resolving;
    const current = draft.snapshotId === ctx.snapshot(view), validated = current && draft.valid === true &&
      draft.validation?.hash === draft.hash && draft.validation?.snapshotId === draft.snapshotId;
    const paths = (value, prefix = "") => Object.entries(value || {}).flatMap(([key, v]) => {
      if (key === "shipIds") return [];
      const path = prefix ? `${prefix}.${key}` : key;
      return !["flight", "captain"].includes(path) && v && typeof v === "object" &&
        !Array.isArray(v) && Object.keys(v).length ? paths(v, path) : [path];
    });
    const changed = new Map();
    for (const group of command.groups || []) {
      const fields = paths(group);
      if (!fields.length) continue;
      const key = JSON.stringify(fields.sort());
      if (!changed.has(key)) changed.set(key, { shipIds: [], fields });
      changed.get(key).shipIds.push(...group.shipIds);
    }
    const changes = [...changed.values(), ...(patternShipIds?.length ?
      [{ shipIds: patternShipIds, fields: [command.patternStrike ? "patternStrike" : "patternDetach"] }] : [])];
    const ownership = (command.groups || []).filter(g => Object.keys(g).some(k => k !== "shipIds")).flatMap(g =>
      g.shipIds.flatMap(id => {
        const ship = view.own.find(s => s.id === id);
        if (!ship) return [];
        const patch = ctx.defencePatch(ship, command), table = taskOrderTable(view, ship, patch);
        const relevant = table.rows.filter(r => r.shadows || r.conditional?.length || r.blocked?.length);
        return [{ shipId: id, flight: { installedOwner: ship.flightOwner ?? "commander",
          installedStatus: ctx.flightStatus(ship, view.time), staged: !!patch.flight,
          continuation: ["complete", "complete-coasting"].includes(ctx.flightStatus(ship, view.time)) ? "completed-mission-not-restarted" : "retain-standing-clocks" },
          notices: table.notices, affectedModules: relevant.map(r => ({
            ...ctx.pick(r, ["moduleId", "writer", "shadows", "conditional", "blocked"]) })),
          inspect: { tool: "inspect", kind: "ship", id, facet: "effective-orders" } }];
      }));
    const blockers = [...(!current ? [{ code: "STALE_BOUNDARY" }] : []),
      ...(context.pendingMutation ? [{ code: "RECEIPT_UNCERTAIN" }] : []),
      ...(sealed ? [{ code: "BOUNDARY_SEALED" }] : []),
      ...(!validated ? [{ code: "VALIDATION_REQUIRED" }] : []),
      ...(coverage?.unaddressed?.length ? [{ code: "SHIP_UNADDRESSED", shipIds: coverage.unaddressed.map(s => s.shipId) }] : []),
      ...(draft.latestValidation?.hash === draft.hash ? draft.latestValidation.blockers || [] : [])];
    return { snapshotId: ctx.snapshot(view), draftSnapshotId: draft.snapshotId, draftId: draft.id,
      revision: draft.revision ?? 1, hash: draft.hash, status: context.pendingMutation ? "receipt-uncertain" :
        sealed ? "sealed-awaiting-application" : current ? "staged-not-installed" : "stale-boundary",
      installed: false, validation: { status: validated ? "passed" : draft.rejected ? "failed" : "required",
        ...(draft.latestValidation ? { latest: draft.latestValidation, stale: draft.latestValidation.hash !== draft.hash || !current ||
          draft.latestValidation.revision !== undefined && draft.latestValidation.revision !== (draft.revision ?? 1) } : {}) },
      changes, retainsUnlistedFields: true, retainStanding: command.continue || [], deliberateReserves: command.hold || [],
      reconfigure: command.reconfigure || [], ownership,
      preview: savedPreviewStatus(view, draft, context.savedPreview), blockers,
      next: context.pendingMutation ? { tool: "recovery_status" } : !current || sealed ? { tool: "situation" } :
        { tool: validated ? "seal_draft" : "validate_draft", draftId: draft.id, snapshotId: draft.snapshotId,
          ...(validated ? { hash: draft.hash } : {}) },
      atomicCommit: { tool: "orders" } };
  }
function boundedInspectionRows(record, limit = 2800) {
    if (ctx.bytes(record) <= limit) return [record];
    const identity = ctx.pick(record, ["record", "moduleId", "shipId", "contactId", "receiverId", "type", "id", "at", "status", "reason"]);
    const fields = [];
    const split = (path, value) => {
      if (ctx.bytes({ path, value }) <= 2000) { fields.push({ path, value }); return; }
      if (Array.isArray(value)) value.forEach((v, i) => split([...path, i], v));
      else if (value && typeof value === "object")
        Object.entries(value).forEach(([key, v]) => split([...path, key], v));
      else {
        const chars = Array.from(value);
        for (let i = 0; i < chars.length; i += 400)
          fields.push({ path, value: chars.slice(i, i + 400).join(""),
            textSlice: { start: i, end: Math.min(i + 400, chars.length), codepoints: chars.length } });
      }
    };
    for (const [key, value] of Object.entries(record))
      if (!Object.hasOwn(identity, key)) split([key], value);
    const fieldRecord = record.record === "module-table" ? "module-field" : `${record.record}-field`;
    return [{ ...identity, fieldsPaged: fields.length,
      meaning: `Exact field-path values follow in ${fieldRecord} rows; textSlice uses Unicode codepoint offsets. Follow next.` },
    ...fields.map(field => ({ ...identity, record: fieldRecord, ...field }))];
  }
function taskOrderTable(view, ship, patch) {
    const program = patch.captain || ship.captain?.program || view.source.standingOrders;
    const table = deps.Commands.effectiveOrderTable(ship, { patch, program, time: view.time });
    for (const row of table.rows) for (const write of row.conditional || []) {
      write.source = program?.entrySources?.responses?.[write.id] || program?.entrySources?.options?.[write.id] ||
        (write.id === "pending-captain-amendment" ? "captain-amendment" : "response");
      write.programStatus = write.id === "pending-captain-amendment" ? "pending-not-applied" :
        patch.captain ? "staged-not-installed" : "installed";
    }
    return table;
  }
function taskInspection(view, ship, facet, context) {
    const patch = ctx.defencePatch(ship, context.command), table = taskOrderTable(view, ship, patch);
    const common = { record: "ownership", shipId: ship.id, at: view.time, status: table.status,
      installedFlightOwner: ship.flightOwner ?? "commander",
      installedFlightStatus: ctx.flightStatus(ship, view.time), stagedFlight: patch.flight || null,
      stagedFlightOwner: patch.flight ? "commander(draft)" : null,
      notices: table.notices, inspect: { kind: "ship", id: ship.id, facet: "effective-orders" } };
    if (facet === "departure") {
      const slots = ctx.captureSlots(view, ship), m = ctx.mission(view, ship), c = ctx.conditions(view, ship, true);
      return [common, { record: "cargo", status: slots.status, loaded: slots.loaded, capacity: slots.capacity,
        moduleIds: [...slots.occupied], ownCargo: (view.relic.ownCargo || []).filter(r => ship.inventory?.some(m => m.id === r.moduleId)) },
        { record: "route", flight: ship.flight, progress: ship.flightProgress ?? null, goal: m.goal,
          task: deps.Commands.taskSummary(ship, view.time, view), geometry: ctx.geometry(view, ship),
          recovery: ship.flightRecovery || ship.captain?.flightRecovery || null },
        { record: "extraction", layer: 0, outerRadiusKm: extractionRadius(view),
          ownLayer: ship.layer, ownRadiusKm: Math.hypot(ship.x, ship.y), geometryOnly: true },
        { record: "guidance", blockers: c.remaining, status: c.status,
          inspect: { kind: "ship", id: ship.id, facet: "conditions" } },
        { record: "preview", ...savedPreviewStatus(view, context.draft, context.savedPreview, ship.id) }]
        .flatMap(row => boundedInspectionRows(row, 2400));
    }
    const threats = ctx.engagementContacts(view, ship).map(c => ({ record: "delivered-evidence", contactId: c.id,
      receiverId: ship.id, ...ctx.pick(c, ["kind", "layer", "measurementEpoch", "epoch", "deliveredAt", "positionSigma", "velocitySigma",
        "bearingSigma", "origin", "observationId", "sourceId", "observerId", "provenance"]),
      ageSeconds: ctx.contactAge(view, c), geometry: ctx.geometry(view, ship, { mode: "strike", contactId: c.id }),
      inspect: { kind: "contact", id: c.id, shipId: ship.id, facet: "fire-control" } }));
    return [common, { record: "capability", ...deps.Commands.taskSummary(ship, view.time, view),
      currentStandingFireBlocker: ctx.fireBlocker(view, ship, ctx.receiverFireTargets(view, ship, ctx.laserIntents(ship)), ctx.laserIntents(ship)),
      inspect: { kind: "ship", id: ship.id, facet: "fire-control" } },
      ...table.rows.filter(r => ["laser", "shield", "sensor"].includes(r.type)).map(row => ({ record: "module", ...row })),
      ...ctx.resources(view, ship, true).modules.filter(r => ["laser", "shield", "sensor"].includes(r.type))
        .map(row => ({ record: "resource", ...row })),
      ...threats].flatMap(row => boundedInspectionRows(row, 2400));
  }
function compactCommitment(ledger) {
    const result = { ...ctx.pick(ledger, ["snapshotId", "draftId", "revision", "hash", "status", "installed"]),
      validation: { status: ledger.validation.status, ...(ledger.validation.stale ? { latestResultStale: true } : {}) },
      changes: ledger.changes, retainStanding: ledger.retainStanding, deliberateReserves: ledger.deliberateReserves,
      preview: ctx.pick(ledger.preview, ["status", "previewId", "scope", "horizonSeconds"]),
      blockers: ledger.blockers.map(b => ctx.pick(b, ["code", "shipId", "shipIds", "path"])),
      next: ledger.next, details: { tool: "read_draft", draftId: ledger.draftId, facet: "summary" } };
    const ownership = ledger.ownership.filter(r => r.notices.length || r.affectedModules.length).map(r => ({
      shipId: r.shipId, codes: r.notices.map(n => n.code), inspect: r.inspect }));
    if (ownership.length) result.ownership = ownership;
    if (ctx.bytes(result) > 2400) {
      result.ownership = { hulls: ownership.length, details: result.details };
      if (ctx.bytes(result) > 2400) {
        result.changes = { hulls: ledger.changes.reduce((n, r) => n + r.shipIds.length, 0), details: result.details };
        result.blockers = { count: ledger.blockers.length, details: result.details };
      }
    }
    return result;
  }
const terminalReasonText = { "time-limit": "Time limit reached", "simulated-time-limit": "Simulated time limit reached",
    "skirmish-time-limit": "Skirmish time limit reached", "relic-extracted": "Extraction target reached", concession: "Concession",
    "no-capture-hardware": "No capture hardware remains", "holds-the-field": "One side holds the field",
    "both-sides-immobile": "Both sides immobile", "side-immobile": "A side has no operational drives",
    "no-relics-remaining": "No relics remain", "skirmish-defender-immobile": "Defender immobile",
    "skirmish-attacker-neutralized": "Attacker neutralized", "skirmish-capture-hardware-destroyed": "Defender capture hardware destroyed",
    "skirmish-relic-secured": "Relic secured on site", "skirmish-relic-denied": "Relic extracted before on-site securing" };
function terminalExplanation(outcome, side, totals) {
    const opponent = side === "a" ? "b" : side === "b" ? "a" : null;
    const versus = pair => pair && opponent && Number.isFinite(pair[side]) && Number.isFinite(pair[opponent]) ?
      `you ${pair[side]} vs opponent ${pair[opponent]}` : null;
    const extractions = versus(outcome.score), hardware = versus(totals);
    const label = terminalReasonText[outcome.reason] || (outcome.reason ? `Terminal reason ${outcome.reason}` : "Terminal reason unavailable");
    const decided = outcome.ranking === "extracted-relics" ? `decided by extractions${extractions ? ` (${extractions})` : ""}` :
      outcome.ranking === "opposing-destroyed-module-purchase-points" ?
        `extractions tied${extractions ? ` (${extractions})` : ""}; decided by destroyed opposing hardware points${hardware ? ` (${hardware})` : ""}` :
      outcome.ranking === "draw" ? `extractions and destroyed hardware points tied${hardware ? ` (${hardware})` : ""}` :
      outcome.ranking === "scenario" ? `decided by this scenario rule${outcome.message ? `: ${outcome.message.replace(/\.$/, "")}` : ""}` +
        (hardware ? `; destroyed hardware points (${hardware}) did not decide it` : "") : null;
    return `${label}${Number.isFinite(outcome.time) ? ` at t=${Math.round(outcome.time)} s` : ""}${decided ? `; ${decided}` : ""}.`;
  }
function outcomeSummary(observation) {
    if (observation?.phase !== "complete" || !observation.outcome) return null;
    const outcome = observation.outcome, side = observation.side;
    const result = outcome.winner === side ? "won" : ["a", "b"].includes(outcome.winner) ? "lost" :
      outcome.winner === null || outcome.winner === "draw" ? "draw" : "unknown";
    const totals = outcome.materielDestroyed ?? outcome.materialScore;
    const explanation = terminalExplanation(outcome, side, totals);
    const opposing = side === "a" ? "b" : "a";
    const ownLosses = outcome.lossesBySide?.[side] ?? (totals ? { purchasePoints: totals[opposing] } : null);
    const opposingLosses = outcome.lossesBySide?.[opposing] ?? (totals ? { purchasePoints: totals[side] } : null);
    const causes = summary => (summary?.causes || []).map(c =>
      `${c.hulls} hulls / ${c.purchasePoints} points to ${c.cause}${c.bodyName ? ` at ${c.bodyName} (${c.bodyId})` : ""}`).join("; ");
    const lossText = ownLosses && opposingLosses ? ` You lost ${ownLosses.purchasePoints} points${causes(ownLosses) ? ` (${causes(ownLosses)})` : ""}; ` +
      `opponent lost ${opposingLosses.purchasePoints} points${causes(opposingLosses) ? ` (${causes(opposingLosses)})` : ""}. Opposing causes: post-match disclosure.` : "";
    return { result, message: `${result === "won" ? "You won" : result === "lost" ? "You lost" :
      result === "draw" ? "Draw" : "Outcome unavailable"}.${outcome.message ? ` ${outcome.message}` : ""}${lossText}`,
      ...ctx.pick(outcome, ["winner", "reason"]), ...(explanation ? { explanation } : {}),
      ...(ownLosses ? { ownLosses } : {}), ...(opposingLosses ? { opposingLosses: {
        ...opposingLosses, disclosure: "post-match" } } : {}),
      ...(totals ? { materielDestroyed: ctx.pick(totals, ["a", "b"]),
        opposingMaterielDestroyedBy: ctx.pick(totals, ["a", "b"]),
        materielMeaning: "Destroyed hardware purchase points credited to each side; warheads count zero." } : {}) };
  }
function currentOfficerResult(view, ship, result) {
    if (!result) return false;
    const revision = ship.captain?.commandRevision;
    if (ctx.finite(revision) && ctx.finite(result.commandRevision) && result.commandRevision < revision) return false;
    const { turn, turnReport } = view.source, at = result.time ?? result.lastAt;
    if (!ctx.finite(result.commandRevision) && ship.captain?.fleetDirective?.issuedAt > at) return false;
    const start = turnReport?.startTime ?? turnReport?.from;
    if (ctx.finite(turn) && result.turn === turn) return true;
    // SYSTEM publishes the next planning turn after recording the execution turn.
    if (ctx.finite(turn) && ctx.finite(result.turn) && result.turn < turn &&
        (result.turn !== turn - 1 || !ctx.finite(start) || !ctx.finite(at) ||
          at < start || at > (turnReport.endTime ?? turnReport.to ?? view.time))) return false;
    return !ctx.finite(start) || !ctx.finite(at) || at >= start;
  }
function captainAttention(ship, view) {
    const { attention, lastDecision } = ship.captain || {};
    const result = attention && typeof attention === "object" &&
      (ctx.finite(attention.turn) || ctx.finite(attention.time) || ctx.finite(attention.commandRevision)) ? attention : lastDecision;
    return attention && (!result || currentOfficerResult(view, ship, result)) ? attention : null;
  }
function officerFailureDecision(ship, view) {
    const last = ship.captain?.lastDecision;
    return (last?.error || ["fallback", "unresolved", "partial"].includes(last?.status)) &&
      currentOfficerResult(view, ship, last) ? last : null;
  }
const officerFailing = (ship, view) => !!(ship.doctrineState?.error || ship.captain?.doctrineState?.error ||
  officerFailureDecision(ship, view));
const officerRecovery = {
    CAPTAIN_INPUT_LIMIT: "The watch was not consulted: even its minimal representation (own state, directive, authority, options and a few nearest contacts; other evidence is compacted automatically) exceeded the Decision1 input budget; prepared responses and standing orders still ran. Shorten the orders, options or responses, or use fewer text wakeWhen conditions; set_captain_orders and validate_draft report the per-field budget.",
    CAPTAIN_PARTIAL_ORDERS: "Feasible systems/module parts were applied; the flight part was not. Give this hull a feasible flight or change the response.",
    CAPTAIN_INVALID_ORDERS: "The captain's orders failed validation and standing orders were retained. Fix the named field or change the response.",
    CAPTAIN_RESPONSE: "The captain conversation ended without a successful submit_decision, even after one automatic reminder; nothing it staged was applied. Prepared responses ran if their events fired; otherwise standing orders continued. Its next wake is a fresh attempt; for instant cover without a model install a deterministic preset (evade-and-shield, shield-on-fire or hold-site).",
    CAPTAIN_TIMEOUT: "The captain did not submit within its wall-clock budget; nothing it staged was applied and standing orders/reflexes stayed in force. It re-wakes automatically as a fresh decision after its configured wake window (at most 3 consecutive failures). If the hull needs orders now, give it flight/system orders directly; for instant cover without a model use set_captain_orders({ships,preset:'evade-and-shield',snapshotId}) (omit orders).",
  };
function responseDiagnosticText(d) {
    if (!d) return "";
    const what = d.reason === "submit-rejected" ? `submit_decision rejected${d.submitError ? ` (${d.submitError}${d.field && d.field !== "submit_decision" ? ` at ${d.field}` : ""})` : ""} with no successful resubmission` :
      "turn ended without calling submit_decision";
    const work = [d.toolCalls !== null && d.toolCalls !== undefined ? `${d.toolCalls} tool calls` : null,
      Number.isFinite(d.rounds) ? `${d.rounds}/${d.roundLimit ?? 10} rounds` : null,
      d.failedCalls ? `${d.failedCalls} rejected` : null].filter(Boolean).join(", ");
    const recovery = d.recovery === "standing-orders" ? "standing orders retained" :
      d.recovery?.startsWith("prepared-response:") ? `prepared response ${d.recovery.slice(18)} applied instead` :
        d.recovery ? "deterministic fallback applied" : "";
    return `${what}${work ? ` (${work})` : ""}${d.stagedOrders?.length ? `; staged ${d.stagedOrders.join("+")} not applied` : ""}${recovery ? `; ${recovery}` : ""}`;
  }
const shieldTerm = r => r.shieldBasis === "weakest" ? "weakest/facing shield" : r.shieldBasis === "lowest" ? "lowest shield bank" :
    r.shieldBasis === "facing" ? "facing-bank charge" : "shield";
const responseTrigger = r => r.when === "shield-low" ? `${shieldTerm(r)}<${Math.round(r.shieldBelow * 100)}%` :
    r.when === "shield-draining" ? `shield empty in <${r.secondsToEmpty}s` :
      r.when === "coverage-loss" ? `raised facing cover<${Math.round(r.coverageBelow * 100)}% under fire ≤${r.pressureSeconds ?? 30}s` :
      r.when === "damage" ? (r.minHpLoss !== undefined ? `damage>=${r.minHpLoss}hp` : "any new damage") : r.when;
const watchActive = watch => !!watch;
function compileOutcome(ship) {
    const c = ship.captain?.compilation, program = ship.captain?.program;
    if (!["failed", "unavailable"].includes(c?.status)) return null;
    const later = Number.isFinite(c.revision) && (ship.captain?.revision ?? 0) > c.revision;
    const explicit = [...(program?.responses || []), ...(program?.watch?.options || []), ...(program?.watch?.wakeWhen || [])].map(e => e.id);
    return { ...c, superseded: later ? "later-program-revision" : explicit.length ? "explicit-program-active" : null, explicit };
  }
const tAt = at => Number.isFinite(at) ? ` t=${Math.round(at * 100) / 100}` : "";
function captainPolicy(view, ship, compact = false, draft = false) {
    const available = ship.officerRouting?.available || ship.captain?.lastDecision?.routing?.available;
    const context = { compilation: ship.captain?.compilation, conversation: available?.conversation, installed: !draft };
    const tier = deps.CaptainOrders.programClass(ship.captain?.program, context).tier;
    if (tier === "hold" || tier === "captain-default") return programPolicy(ship.captain?.program, context);
    const text = compact ? compactPolicy(ship.captain?.program, context) : programPolicy(ship.captain?.program, context);
    const last = ship.captain?.lastDecision;
    const compilation = ship.captain?.compilation, outcome = compileOutcome(ship);
    const state = ship.captain?.pending ? `installed program retained; staged captain result at t=${ship.captain.pending.applyAt}` :
      outcome?.superseded ? `text compile failed${tAt(compilation.at)} (${compilation.reason || "invalid program"}), superseded: ${
        outcome.superseded === "later-program-revision" ? "later program installed" : `explicit ${outcome.explicit.slice(0, 2).join(",")} active`}` :
      compilation?.status === "failed" ? `compile failed${tAt(compilation.at)}: ${compilation.reason || last?.error?.code || "invalid program"}; standing orders and reflexes retained; recovery: preset evade-and-shield (instant, no model) or re-seal shorter orders` :
      compilation?.status === "deterministic" ? `deterministic ${compilation.preset ? `preset ${compilation.preset}` : "reflexes"}, no model compile` :
      last?.status === "dropped" ? `captain result dropped: ${last.dropReason}` :
      compilation?.status === "compiled" ? `compiled program: ${compilation.options} options/${compilation.wakes} wakes` : null;
    const policy = state ? `${state}; ${text}` : text;
    const failure = ship.doctrineState?.error || ship.captain?.doctrineState?.error;
    const decision = officerFailureDecision(ship, view);
    return failure || decision ? `${policy} !${failure?.code || decision?.error?.code || decision?.status}` : policy;
  }
function compactPolicy(program, context = {}) {
    const cls = deps.CaptainOrders.programClass(program, context), watch = program?.watch;
    const responses = (program?.responses || []).map(r => `${responseTrigger(r)}→${r.id}`);
    const prepared = responses.length ? ` [${responses.slice(0, 3).join(",")}${responses.length > 3 ? `,+${responses.length - 3}` : ""}]` : "";
    const watchText = () => `watch ${watch?.options?.length || 0}opt ${watch?.wakeWhen?.length || 0}wake /${deps.CaptainOrders.watchDecisionSeconds(program)}s${prepared}`;
    switch (cls.tier) {
      case "hold": return `${cls.posture}${prepared}`;
      case "md1-watch": return `${cls.posture}; ${watchText()}`;
      case "prose-pending-compile": return cls.compile === "pending-validate" ? `uncompiled prose; flight/systems retained${prepared}` :
        cls.compile === "unavailable" ? `prose cannot compile${prepared}` : `prose compilation ${cls.compile}; ${watchText()}`;
      case "deterministic": return `${cls.posture}${prepared}`;
      default: return cls.posture;
    }
  }
function programPolicy(program, context = {}) {
    const cls = deps.CaptainOrders.programClass(program, context), watch = program?.watch;
    const responses = (program?.responses || []).map(r => `${responseTrigger(r)} → ${r.id}`);
    const prepared = responses.length ? `deterministic: ${responses.slice(0, 4).join(", ")}` +
      (responses.length > 4 ? ` +${responses.length - 4} more` : "") : "";
    const options = watch?.options?.length || 0, wakes = watch?.wakeWhen?.length || 0, escalations = watch?.escalations?.length || 0;
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const watchText = () => `watch ${plural(options, "option")}, ${plural(wakes, "wake")}${escalations ? `, ${plural(escalations, "escalation")}` : ""}; ` +
      `Decision1 reviews on material changes, then every ${deps.CaptainOrders.watchDecisionSeconds(program)}s while an ongoing trigger remains live and an option or wake is eligible${prepared ? `; ${prepared}` : ""}`;
    switch (cls.tier) {
      case "hold": return `${cls.posture}; no model wakes; ${prepared ? `${prepared} (only on their triggers)` : "0 reflexes"}`;
      case "prose-pending-compile": return cls.compile === "unavailable" ? `${cls.line}${prepared ? `; ${prepared}` : ""}` : cls.compile === "pending-validate" ?
        `uncompiled prose; current flight and systems remain in force; validate_draft to compile${prepared ? `; ${prepared}` : ""}` :
        `prose compilation ${cls.compile}; installed flight, systems and reflexes act now${watch ? `; ${watchText()}` : ""}`;
      case "md1-watch": return `${cls.posture}; ${watchText()}`;
      case "deterministic": return prepared ? `${cls.posture}; ${prepared}` : cls.posture;
      case "captain-default": return `${cls.posture}: material events only; no flight delegation by default`;
      default: return cls.posture;
    }
  }
function programSummary(program, context = {}) {
    const cls = deps.CaptainOrders.programClass(program, context);
    return { tier: cls.tier, compile: cls.compile, policy: programPolicy(program, context) };
  }
const textOnly = program => deps.CaptainOrders.needsCompile(program) && !program.watch && !program.responses?.length;
function resolvedPolicy(ship, program, authored, status) {
    const effects = orders => {
      orders ||= {};
      const modules = Object.entries(orders.moduleMissions || {}).map(([id, patch]) => ({
        id, type: ship.inventory?.find(m => m.id === id)?.type ?? "unknown", patch }));
      return { changed: { flight: orders.flight ?? null, systems: orders.systems || {}, modules },
        preserved: { flight: !orders.flight, capture: !orders.flight && !modules.some(m => m.type === "capture"),
          systems: ["shield", "sensor", "laser", "deceiver"].filter(type => !orders.systems?.[type] && !modules.some(m => m.type === type)),
          modules: "All fields and modules not patched retain their settings and clocks." } };
    };
    const source = (field, entry) => {
      const original = field === "responses" ? authored?.responses : authored?.watch?.[field];
      return original?.some(e => e.id === entry.id && JSON.stringify(e) === JSON.stringify(entry)) ?
        authored?.entrySources?.[field]?.[entry.id] || "commander/explicit" : "text-compilation/captain-amendment";
    };
    const templateEffects = action => {
      if (!action?.verb) return null;
      const a = action, verb = a.verb, orders = {}, modules = type =>
        (ship.inventory || []).filter(m => m.hp > 0 && m.type === type);
      const flights = { evade: "burn", "break-off": "waypoint/orbit", rendezvous: "waypoint/orbit",
        "abandon-capture": "coast", "resume-capture": "capture", rejoin: "waypoint", screen: "waypoint",
        orbit: "orbit", intercept: "intercept", tail: "waypoint" };
      if (flights[verb]) orders.flight = { mode: flights[verb],
        ...(verb === "evade" ? { duration: a.seconds ?? 60, power: 1 } : {}),
        ...(a.altitude !== undefined || verb === "orbit" ? { altitude: a.altitude ?? 80 } : {}) };
      if (verb === "abandon-capture") orders.moduleMissions = Object.fromEntries(modules("capture").map(m => [m.id, null]));
      if (verb === "hold-fire") orders.systems = { laser: { enabled: false } };
      if (verb === "weapons-free") orders.systems = { laser: { enabled: true,
        ...(a.targets ? { mode: a.targets === "auto" ? "auto" : "track",
          firePolicy: "standard", targetId: a.targets, targetIds: null } : {}) } };
      if (verb === "point") orders.systems = { [a.system]: { mode: a.target === "bearing:incoming" ? "fixed" : "track",
        [a.target === "bearing:incoming" ? "heading" : "targetId"]: a.target } };
      if (verb === "sensor") orders.systems = { sensor: { mode: a.target === "bearing:incoming" ? "fixed" : a.mode,
        ...(a.active !== undefined ? { active: a.active } : {}), ...(a.heading !== undefined ? { heading: a.heading } : {}),
        ...(a.target ? { [a.target === "bearing:incoming" ? "heading" : "targetId"]: a.target } : {}) } };
      if (verb === "shield-schedule") orders.moduleMissions = Object.fromEntries(modules("shield")
        .sort((a, b) => a.id.localeCompare(b.id)).map((m, i) => [m.id, { enabled: true,
          strategy: a.preset === "alternate-pairs" ? "cycle" : "steady",
          ...(a.preset === "alternate-pairs" ? { schedule: { period: a.period ?? 2, duty: .5, phase: i % 2 * (a.period ?? 2) / 2 } } : {}),
          ...(a.preset === "facing:incoming" ? { mode: "fixed", heading: "bearing:incoming" } : {}) }]));
      return { ...effects(orders), symbolic: true,
        resolvedAt: "Each review binds the unchanged action's receiver-local target, heading and destination references." };
    };
    const actions = status === "installed" ? policyActions(ship, program) : [];
    const doctrines = deps.CaptainOrders.doctrineSummaries(program, status === "installed" ?
      ship.doctrineState ?? ship.captain?.doctrineState : undefined);
    const doctrineEffects = id => {
      const doctrine = doctrines.find(d => d.id === id);
      return doctrine ? { switchTo: id, description: doctrine.description ??
        "The selected doctrine computes its patches from receiver-local evidence when evaluated.", symbolic: true } : null;
    };
    return { status, ...(status === "installed" ? { trace: actions.map(a => `${a.what} ${a.state}${a.reason ? ` (${a.reason})` : ""}` +
        `${tAt(a.at)}${Number.isFinite(a.until) ? ` until t=${a.until}` : ""}`).join("; ") || "no officer activity", actions } : {}),
      ...(doctrines.length ? { doctrines } : {}),
      orders: program?.orders ?? null, ...(program?.briefing ? { briefing: program.briefing } : {}), reviewSeconds: program?.reviewSeconds ?? null,
      authority: program?.authority ?? null, compilation: ship.captain?.compilation ? { ...ship.captain.compilation,
        ...(compileOutcome(ship)?.superseded ? { superseded: compileOutcome(ship).superseded } : {}) } : null,
      reflexes: (program?.responses || []).map(r => ({ ...r, source: source("responses", r),
        effects: effects(r.orders), ...(r.cover ? { withdrawalEffects: effects({ flight: r.cover.withdrawal }),
          duration: { until: "No received beam for clearSeconds", clearSeconds: r.cover.clearSeconds, resume: r.cover.resume,
            departure: deps.CaptainOrders.returnLabel(r.cover.return || null), ...(r.cover.return ? { return: r.cover.return } : {}) } } : {}),
        ...(r.escape ? { departure: deps.CaptainOrders.returnLabel(r.escape.return || null) } : {}) })),
      md1: { builtins: program?.watch ? ["continue", "wake-captain"] : [],
        options: (program?.watch?.options || []).map(o => ({ ...o, source: source("options", o),
          condition: { kind: "model-judgment-not-hard-gate", text: o.chooseWhen },
          ...(o.change ? { effects: effects(o.change) } : o.doctrine !== undefined ? {
            effects: doctrineEffects(o.doctrine),
            binding: "Selects the named doctrine subject to its switch dwell; orders are computed by that doctrine, not by the option."
          } : { template: o.action,
            effects: templateEffects(o.action),
            binding: "Delivered hooks and current fire-control eligibility are checked at each review." }) })) },
      wakes: (program?.watch?.wakeWhen || []).map(w => ({ ...w, source: source("wakeWhen", w) })),
      modules: (ship.inventory || []).filter(m => m.hp > 0).map(m => ({ id: m.id, type: m.type, mission: m.mission ?? null })),
      semantics: "Patch effects preserve unmentioned settings; flight changes may pause excavation outside capture geometry and reset unfinished coupling. Text chooseWhen is not a predicate." };
  }
function policyActions(ship, program) {
    const captain = ship.captain || {}, out = [], last = captain.lastDecision;
    const states = new Map((captain.responseState || []).map(r => [r.id, r]));
    for (const r of program?.responses || []) {
      const row = states.get(r.id), rearm = row?.rearm ? `re-arms when ${row.rearm}` : r.when === "shield-low" ? `re-arms when ${deps.CaptainOrders.rearmLabel(r)}` :
        r.when === "shield-draining" ? `re-arms when time-to-empty>=${r.secondsToEmpty}s` :
          r.when === "coverage-loss" ? `re-arms at cover>=${Math.round(r.coverageBelow * 100)}% or no fire for ${r.pressureSeconds ?? 30}s` : "re-arms on the next new event";
      const recovery = row?.recovery ? `; recovery ${row.recovery}` : "";
      out.push(row?.state && row.state !== "armed" ? { state: "active", what: `reflex ${r.id}`,
        reason: `fired; ${row.state === "fired-awaiting-revert" ? `recovery pending; ${row.readiness === "armed" ? "re-armed" : rearm}` : rearm}${recovery}`, at: row.lastFiredAt } :
        { state: "active", what: `reflex ${r.id}`, reason: `armed: ${responseTrigger(r)}${recovery}` });
    }
    if (watchActive(program?.watch)) out.push({ state: "active", what: "Decision1 watch",
      reason: `${program.watch.options?.length || 0} options/${program.watch.wakeWhen?.length || 0} wakes, review ${deps.CaptainOrders.watchDecisionSeconds(program)}s` });
    const c = captain.compilation, outcome = compileOutcome(ship);
    if (c?.status === "pending" || c?.status === "compiling") out.push({ state: "pending", what: "text compilation",
      reason: c.status === "pending" ? "awaiting next captain wake" : "captain compiling", at: c.at ?? null });
    if (outcome) out.push({ state: outcome.superseded ? "superseded" : "failed", what: "text compilation",
      reason: `${c.reason || c.status}${outcome.superseded ? `; ${outcome.superseded}` : "; standing orders and reflexes retained"}`, at: c.at ?? null,
      ...(!outcome.superseded && c.recovery ? { recovery: c.recovery } : {}) });
    if (c?.status === "deterministic") out.push({ state: "active", what: "deterministic preset", reason: `${c.preset}: installed without model compilation` });
    // Latest consequential decision outcome, unless a later decision superseded it.
    const recent = [...(captain.decisions || [])].reverse();
    const failure = recent.find(d => ["partial", "dropped", "fallback", "unresolved"].includes(d.status));
    const newer = failure && recent.slice(0, recent.indexOf(failure)).some(d => d.status === "decided" && d.decision?.officer === failure.decision?.officer);
    const issue = failure?.error?.issues?.[0];
    if (failure) {
      const detail = issue ? `${issue.code || failure.error.code}: ${String(issue.message || "").slice(0, 120)}` :
        failure.error?.diagnostic ? `${failure.error.code}: ${responseDiagnosticText(failure.error.diagnostic)}` :
          failure.status === "dropped" ? Object.values(ctx.pick(officerNotice(ship, failure), ["what", "why", "recovery"])).join(" · ") :
            failure.dropReason || failure.error?.code || failure.status;
      if (failure.status === "partial") {
        out.push({ state: newer ? "superseded" : "failed", what: `${failure.decision?.officer || "captain"} ${(failure.partial?.omitted || ["flight"]).join("+")}`,
          reason: detail, at: failure.time });
        out.push({ state: newer ? "superseded" : "applied", what: `${failure.decision?.officer || "captain"} systems/modules`, reason: "feasible remainder applied", at: failure.time });
      } else out.push({ state: newer ? "superseded" : "failed", what: `${failure.decision?.officer || "captain"} ${failure.status === "dropped" ? "delayed result" : "decision"}`,
        reason: detail, at: failure.time });
    } else if (last?.status === "decided" && last.decision?.kind !== "continue" && !captain.pending)
      out.push({ state: "applied", what: `${last.decision?.officer || "core"} decision`, reason: last.decision?.actionId || last.decision?.kind, at: last.time });
    if (captain.pending) out.push({ state: captain.pending.state?.status === "superseded-awaiting-rejection" ? "superseded" : "delayed",
      what: `captain ${Object.keys(captain.pending.orders || {}).join("+") || "decision"}`,
      reason: captain.pending.state?.reason ? `${captain.pending.state.reason}; entire delayed result will be rejected` :
        captain.pending.entry?.thinking ? `${captain.pending.entry.thinking.rounds} thinking rounds; not installed` : "not installed",
      at: captain.pending.entry?.time ?? null, until: captain.pending.applyAt });
    return out;
  }
function routingWhy(reason, program) {
    if (reason === "watch-absent") return program?.responses?.length ?
      "deterministic reflexes armed; model watch not configured (not a reflex failure)" :
      "model watch not configured; no prepared reflexes";
    return reason;
  }
function officerNotice(ship, entry) {
    const recent = [ship.captain?.lastDecision, ...[...(ship.captain?.decisions || [])].reverse()].filter(Boolean), at = entry.at ?? entry.time;
    const dropped = entry.status === "dropped" || entry.source === "delayed-result-dropped";
    const raw = entry.decision || entry.discarded ? entry : recent.find(d => d.time <= at &&
      (dropped ? d.status === "dropped" && (d.dropReason === (entry.dropReason || entry.reason) || !entry.dropReason && entry.source === undefined) :
        d.routing?.suppressedWake?.time === at));
    if (dropped) {
      const code = raw?.dropReason || entry.reason, orders = raw?.decision?.orders || {};
      const parts = [orders.flight ? `flight:${orders.flight.mode}` : null,
        ...Object.entries(orders.systems || {}).map(([type, fields]) => `${type}:${Object.keys(fields).join("+")}`),
        orders.moduleMissions ? "module settings" : null, orders.captain ? "program amendment" : null,
        orders.messages?.length ? `report to ${orders.messages.map(m => m.to).slice(0, 4).join(",")}` : null,
        orders.separations?.length ? "separation" : null].filter(Boolean);
      const reasons = {
        "hull-unavailable": ["Hull became unavailable before actuation.", "No pending action or report was sent; use another operational hull."],
        "newer-commander-order": ["A newer commander order superseded the pending result.", "Inspect current orders; restage only if still wanted."],
        "program-changed": ["The captain program changed during the delay.", "Inspect the installed policy; validate any replacement."],
        "newer-standing-order": ["Another accepted response changed the standing orders.", "Inspect effective orders before staging a replacement."],
        "flight-changed": ["The flight changed during the captain's delay.", "Preview from current navigation; issue the desired flight directly."],
        "hardware-changed": ["Own hardware changed during the captain's delay.", "Inspect surviving modules and validate a new order."],
        "hull-or-authority-changed": ["Hull grouping or delegated authority changed.", "Inspect current inventory and authority; validate a new order."],
        "CAPTAIN_SURFACE_SAFETY": ["Proposed flight did not pass the current public-body safety forecast; nothing applied.",
          "Preview from current navigation; adjust the flight or issue a validated station/rendezvous order."],
        "match-complete": ["The match ended before actuation.", "No further gameplay action is needed."],
      };
      const [why, recovery] = reasons[code] || [`Delayed result failed current validation (${code || "unknown"}).`,
        "Inspect officer history and current authority; validate corrected orders."];
      return { kind: "dropped-result", code, what: raw?.discarded || parts.slice(0, 4).join("; ") || "pending captain result",
        why, recovery, ...(ctx.finite(raw?.decisionAt ?? raw?.time) ? { decisionAt: raw.decisionAt ?? raw.time } : {}),
        ...(ctx.finite(raw?.thinking?.applyAt ?? raw?.scheduledAt) ? { scheduledAt: raw.thinking?.applyAt ?? raw.scheduledAt } : {}) };
    }
    const wake = entry.routing?.suppressedWake || entry.trigger?.wake || raw?.routing?.suppressedWake;
    if (!wake && entry.source !== "wake-suppressed") return null;
    const code = wake?.reason || entry.reason, until = wake?.availableAt ??
      (code === "captain-result-pending" ? ship.captain?.pending?.applyAt : undefined);
    return { kind: "coalesced-wake", code, what: "another model wake, not a commander order",
      why: code === "captain-result-pending" ? "A captain result is already pending; duplicate work coalesces." :
        `The per-hull wake window coalesced this event${wake?.lane ? `: ${wake.lane} allowance exhausted` : ""}; standing orders and reflexes continued.`,
      ...(wake?.lane ? { lane: wake.lane } : {}),
      ...(ctx.finite(until) ? { availableAt: until } : {}),
      recovery: ship.alive === false ? "Hull unavailable; use another operational hull." :
        `A fresh review is eligible${ctx.finite(until) ? ` at t=${until}` :
          code === "captain-result-pending" ? " after the pending result" : " when the wake allowance reopens"}. For an immediate change, issue commander orders or install a deterministic response.` };
  }
function responseReadiness(ship) {
    const program = ship.captain?.program;
    return (ship.captain?.responseState || []).slice(0, 4).map(row => {
      const r = (program?.responses || []).find(r => r.id === row.id);
      const rearm = row.rearm ? `; re-arms when ${row.rearm}` : r?.when === "shield-low" ? `; re-arms when ${deps.CaptainOrders.rearmLabel(r)}` :
        r?.when === "shield-draining" ? `; re-arms when time-to-empty≥${r.secondsToEmpty}s or drain stops` :
          r?.when === "coverage-loss" ? `; re-arms at cover≥${Math.round(r.coverageBelow * 100)}% or no fire for ${r.pressureSeconds ?? 30}s` : "";
      return `${row.id} ${row.state === "armed" ? `armed (${r ? responseTrigger(r) : row.when})` :
        `fired t=${Math.round(row.lastFiredAt)}${row.readiness === "armed" ? "; re-armed" : rearm}${row.state === "fired-awaiting-revert" && row.recovery ? `; recovery ${row.recovery}` : ""}`}` +
        `${row.coalesced ? `, ${row.coalesced} coalesced` : ""}`;
    });
  }
const notDone = e => ["blocked", "dropped", "suppressed", "fallback", "unresolved", "partial"].includes(e.status) ||
    e.resumeBlocked || e.trigger?.escape && e.trigger.escape.chosen === null;
const concern = e => {
    const x = e.trigger?.escape;
    if (!x || x.chosen === null || notDone(e)) return null;
    const skipped = (x.blocked || []).map(b => `alt${b.index} ${b.reason}${b.detail ? ` (${b.detail})` : ""}`);
    const parts = [...(x.allPoor ? ["every body-clear escape candidate still loses separation from a delivered threat or stays within nominal 2000 km reach; applied the least-bad one"] : []),
      ...(skipped.length ? [`applied alt${x.chosen}${x.derived ? " (derived away-from-delivered-threat)" : ""} after skipping ${skipped.join(", ")}`] : [])];
    return parts.length ? `t=${Math.round(e.at)} ${e.id || e.source}: ${parts.join("; ")}` : null;
  };
function doctrineNotices(report) {
    const logs = report?.notices?.filter(n => n.type === "captain-doctrine-log") || [];
    const count = report?.counts?.["captain-doctrine-log"] ?? logs.length;
    if (!count) return;
    const rows = logs.slice(-2).map(n => ctx.pick(n, ["at", "shipId", "doctrineId", "message", "changedOrders"]));
    return { rows, omitted: Math.max(0, count - rows.length),
      inspect: { kind: "events", facet: "report", eventTypes: ["captain-doctrine-log"] } };
  }
function captainTrace(view, limit = 6, perShip = 4, exceptionalOnly = false) {
    const report = view.source.turnReport?.captainActivity || {};
    const line = (e, shipId) => {
      if (e.source === "doctrine:log") return `t=${Math.round(e.at)} ${e.id}: ${e.reason}${e.applied ? ` (applied ${e.applied})` : ""}`;
      const ship = view.own.find(s => s.id === shipId);
      const notice = ship && ["delayed-result-dropped", "wake-suppressed"].includes(e.source) ? officerNotice(ship, e) : null;
      if (notice) return `t=${Math.round(e.at)} ${notice.what}: ${notice.why} ${notice.recovery}`;
      return `t=${Math.round(e.at)} ${e.id || e.source}${e.trigger ? ` [${triggerText(e.trigger)}]` : ""}` +
      `${e.applied ? ` → ${e.applied}` : ""} ${e.status}${e.error ? ` ${e.error}` : ""}${e.diagnostic ? ` (${responseDiagnosticText(e.diagnostic)})` : ""}${e.reason ? ` ${e.reason}` : ""}` +
      `${e.trigger?.couldNot ? ` couldNot: ${e.trigger.couldNot}.` : ""}${e.trigger?.recovery ? ` Recovery: ${e.trigger.recovery}` : ""}`;
    };
    const rows = Object.entries(report).sort(([a], [b]) => a.localeCompare(b)).flatMap(([shipId, original]) => {
      const ship = view.own.find(s => s.id === shipId);
      if (!ship) return [];
      const operational = ship.alive !== false && ship.inventory?.some(m => m.hp > 0);
      // Keep retained notes and current-window wake outcomes for a lost hull.
      const boundary = operational ? original : { ...original, entries: original.entries.filter(e =>
        e.source === "delayed-result-dropped" || e.source === "wake-suppressed" || e.source === "doctrine:log") };
      const trace = exceptionalOnly ? { ...boundary, entries: boundary.entries.filter(e => e.source !== "doctrine:log" &&
        (notDone(e) || e.retarget || e.trigger?.rejectedWrites?.length || e.applied?.includes("flight:") ||
          e.source === "response:return" && e.status === "cancelled")) } : boundary;
      if (!trace.entries.length) return [];
      const couldNot = trace.entries.filter(notDone).slice(-perShip).map(e => line(e, shipId));
      const logs = trace.entries.filter(e => e.source === "doctrine:log").slice(-perShip).map(e => line(e, shipId));
      const rejected = trace.entries.filter(e => e.trigger?.rejectedWrites?.length).slice(-perShip).flatMap(e =>
        e.trigger.rejectedWrites.map(r => `t=${Math.round(e.at)} ${e.id}: ${r.field} rejected ${r.code} ${r.reason}; applied ${e.applied || "nothing"}`));
      const retarget = trace.entries.filter(e => e.retarget).slice(-perShip).flatMap(e => {
        const lines = e.retarget.groups.slice(0, 2).map(g =>
          `t=${Math.round(e.at)} captain laser retarget ${g.mode}: ${g.targets.length ? g.targets.map(t =>
            `${t.id} (original evidence age ${ctx.finite(t.evidenceAgeSeconds) ? t.evidenceAgeSeconds + "s" : "unknown"})`).join(", ") : "automatic/no explicit target"}` +
          (g.omittedTargets ? `; +${g.omittedTargets} targets (history)` : ""));
        const omitted = Math.max(0, e.retarget.groups.length - 2) + e.retarget.omittedGroups;
        if (omitted) lines[lines.length - 1] += `; +${omitted} groups (captain-timeline)`;
        return lines;
      });
      const concerns = trace.entries.map(concern).filter(Boolean).slice(-perShip);
      const responses = trace.entries.filter(e => e.trigger?.escape).slice(-2).map(responseTrace);
      // A couldNot outcome brings the unified owner view along, so recovery needs no extra ownership inspection.
      const owners = operational && couldNot.length && ship.captain?.program ? deps.Commands.ownerView(ship, null, ship.captain.program).lines : null;
      const clocks = operational && (ship.captain?.clocks || ship.captainClocks);
      return [{ shipId, ...(!operational ? { status: "hull-unavailable" } : {}),
        fired: trace.entries.filter(e => e.source !== "doctrine:log" && !notDone(e)).slice(-perShip).map(e => line(e, shipId)),
        ...(logs.length ? { doctrineLogs: logs } : {}), ...(couldNot.length ? { couldNot } : {}),
        ...(rejected.length ? { rejected } : {}),
        ...(retarget.length ? { retarget } : {}),
        ...(operational && couldNot.length && ship.captain?.wakeBudget ? { wakeBudget: ship.captain.wakeBudget } : {}),
        ...(owners?.length ? { owners } : {}),
        ...(concerns.length ? { concerns } : {}), ...(responses.length ? { responseTrace: responses } : {}),
        ...(trace.entries.length > perShip || trace.omitted ? { omitted: trace.entries.length - Math.min(perShip, trace.entries.length) + trace.omitted } : {}),
        ...(clocks && (couldNot.length || trace.entries.some(e => e.applied?.includes("flight:"))) ?
          { clocks: { at: clocks.at, flight: clocks.flight, capture: clocks.capture.slice(0, 1),
            omittedCaptureClocks: Math.max(0, clocks.capture.length - 1) } } : {}),
        inspect: { kind: "ship", id: shipId, facet: "captain-timeline" } }];
    });
    const acted = Object.entries(report).filter(([id, t]) => view.own.some(s =>
      s.id === id && s.alive !== false && s.inventory?.some(m => m.hp > 0)) && t.entries.some(e => e.applied)).length;
    const blocked = rows.filter(r => (r.couldNot || r.rejected) && r.status !== "hull-unavailable").map(r => r.shipId);
    const unavailable = rows.filter(r => r.status === "hull-unavailable").map(r => r.shipId);
    const retargeted = rows.filter(r => r.retarget).map(r => r.shipId);
    return { rows: rows.slice(0, limit), omittedShips: Math.max(0, rows.length - limit),
      ...(rows.length ? { summary: `Captains this window: ${acted} hull(s) applied orders` +
        (blocked.length ? `; could not act as programmed: ${blocked.join(", ")} (see couldNot)` :
          unavailable.length ? "" : "; nothing blocked") +
        (unavailable.length ? `; boundary outcomes on unavailable hulls: ${unavailable.join(", ")}` : "") +
        (retargeted.length ? `; laser retarget: ${retargeted.join(", ")} (see original evidence ages)` : "") + "." } : {}) };
  }
function effectiveOrderOverview(view, ship, patch = null, program = ship.captain?.program) {
    const owners = deps.Commands.ownerView(ship, patch, program), t = n => ctx.finite(n) ? `t=${Math.round(n)}` : "t=?";
    const responses = (ship.captain?.responseState || []).filter(r => r.state !== "armed" || r.runtime?.lastSkip);
    const trace = patch ? null : captainTrace(view, Infinity, 2).rows.find(r => r.shipId === ship.id);
    const capture = ctx.captureAttention(view, ship).slice(0, 2).map(a => ctx.pick(a, ["targetId", "moduleId", "reason"]));
    const failure = ship.flightProgress?.failure;
    const recovery = ship.flightRecovery || ship.captain?.flightRecovery;
    const hull = patch?.flight ? { ...ship, flight: patch.flight, flightProgress: null } : ship, f = hull.flight || { mode: "coast" };
    const leg = ctx.active(hull), target = leg?.bodyId || leg?.cargoId || leg?.contactId || leg?.nodeId || leg?.targetId;
    const task = `${deps.Commands.taskSummary(hull, view.time, view).task}: ${leg?.mode || "coast"}${target ? ` ${target}` : ""}` +
      `${leg?.moduleId ? ` module ${leg.moduleId}` : ""}${f.mode === "sequence" ? ` (leg ${(hull.flightProgress?.index || 0) + 1}/${f.legs?.length || 0})` : ""}`;
    // Bounded to one effective-orders page: clip progressively rather than drop the record.
    const build = (width, count) => {
      const clip = (text, n = width) => typeof text === "string" && text.length > n ? `${text.slice(0, n - 1)}…` : text;
      const clocks = responses.slice(0, count).map(r => clip(
        `${r.id} ${r.when}: ${r.state}` +
        `${r.runtime?.strikeSuspension ? ` ${r.runtime.strikeSuspension.code}@${r.runtime.strikeSuspension.at}, ${r.runtime.strikeSuspension.contactId}; retained flight; replace program` : ""}` +
        `${ctx.finite(r.runtime?.at) ? ` fired ${t(r.runtime.at)}` : ""}` +
        `${ctx.finite(r.evasion?.restoreAt) ? `; restores prior flight ${t(r.evasion.restoreAt)}` : ""}` +
        `${ctx.finite(r.evasion?.cooldownEndsAt) && r.evasion.state === "cooldown" ? `; cooldown until ${t(r.evasion.cooldownEndsAt)}` : ""}` +
        `${ctx.finite(r.rearmProgress?.cooldownEndsAt) && r.state !== "armed" ? `; re-arm cooldown until ${t(r.rearmProgress.cooldownEndsAt)}` : ""}` +
        `${r.state !== "armed" && r.rearm && !r.runtime?.strikeSuspension ? `; re-arms ${r.rearm}` : ""}` +
        `${r.state === "fired-awaiting-revert" && r.recovery ? `; restores ${clip(String(r.recovery), 120)}` : ""}` +
        `${r.runtime?.lastSkip ? `; last skip ${t(r.runtime.lastSkip.at)} ${clip(String(r.runtime.lastSkip.reason), 80)}` : ""}`));
      const lastIntervention = !patch && deps.CaptainOrders.lastIntervention(ship, view.source.turnReport);
      return { record: "overview", shipId: ship.id, status: patch ? "draft-not-installed" : "standing", at: view.time,
        policyCard: deps.CaptainOrders.compactPolicyCard(program, { installed: !patch, conversation: ship.officerRouting?.available?.conversation,
          doctrineState: patch?.captain ? undefined : ship.doctrineState ?? ship.captain?.doctrineState }),
        ...(lastIntervention ? { lastIntervention } : {}),
        task: clip(task), flightStatus: patch?.flight ? "draft" : ctx.flightStatus(ship, view.time),
        ...(failure && !patch?.flight ? { flightFailure: clip(typeof failure === "string" ? failure : failure.reason || failure.code || JSON.stringify(failure), Math.min(160, width)) } : {}),
        owners: owners.lines.slice(0, 6).map(line => clip(line)), ...(owners.conflicts ? { conflicts: owners.conflicts.slice(0, count).map(c => clip(c)) } : {}),
        ...(clocks.length ? { restoration: clocks } : {}), ...(responses.length > count ? { omittedRestoration: responses.length - count } : {}),
        ...(recovery ? { flightRecovery: clip(typeof recovery === "string" ? recovery : [recovery.status, recovery.reason, recovery.forecast].filter(Boolean).join(": "), Math.min(160, width)) } : {}),
        lastCaptain: patch ? "draft: no installed receipts apply" : trace ? { ...(trace.fired.length ? { fired: trace.fired.slice(-count).map(l => clip(l)) } : {}),
          ...(trace.couldNot ? { couldNot: trace.couldNot.slice(-count).map(l => clip(l)) } : {}), ...(trace.concerns ? { concerns: trace.concerns.slice(-count).map(l => clip(l)) } : {}),
          ...(trace.omitted ? { omitted: trace.omitted } : {}) } : "no own captain activity this window",
        ...(capture.length ? { captureAttention: capture } : {}),
        following: "hull, module (field owner, retainedOverride), response (trigger, writes, resume/re-arm) and draft-change records",
        history: { kind: "officers", id: ship.id, facet: "history" } };
    };
    let value;
    for (const [width, count] of [[220, 4], [140, 2], [90, 2], [60, 1]])
      if (ctx.bytes(value = build(width, count)) <= 2600) break;
    return value;
  }
function pauseOwners(ship) {
    const lines = deps.Commands.ownerView(ship, null, ship.captain?.program).lines.filter(l => /^(flight|capture):/.test(l));
    return lines.length ? `Owners: ${lines.join("; ")}. ` : "";
  }
function responseTrace(e) {
    const x = e.trigger.escape, { escape, ...trigger } = e.trigger;
    const input = v => !v ? undefined : v.present ? { present: true, ...Object.fromEntries(Object.entries(v).filter(([k]) => k !== "present")) } :
      { present: false, missing: v.missing };
    return { at: Math.round(e.at), id: e.id || e.source, trigger: triggerText(trigger) || e.source,
      ...(x.inputs ? { inputs: { incomingBearing: input(x.inputs.incomingBearing), deliveredThreats: input(x.inputs.deliveredThreats) } } : {}),
      alternatives: (x.considered || (x.blocked || []).map(b => ({ index: b.index, status: "blocked", reason: b.reason }))).map(c =>
        `alt${c.index} ${c.alternative || ""} ${c.status}${c.reason ? ` ${c.reason}${c.detail ? ` (${c.detail})` : ""}` : ""}` +
        `${Number.isFinite(c.rangeGainKm) ? ` gain ${c.rangeGainKm} km` : ""}${c.exitSeconds !== undefined ? ` exit ${c.exitSeconds === null ? "none" : `${c.exitSeconds}s`}` : ""}` +
        `${Number.isFinite(c.awayDisplacementKm) ? ` away ${c.awayDisplacementKm} km` : ""}`.replace(/\s+/g, " ").trim()),
      selected: x.chosen === null ? null : `alt${x.chosen}${x.derived ? " derived" : ""}`,
      ...(x.sustain ? { sustain: `renewed at ${x.sustain.elapsedSeconds}/${x.sustain.limitSeconds} s; last beam ${x.sustain.lastBeamAgeSeconds} s ago` } : {}),
      applied: e.applied || null,
      outcome: notDone(e) ? `could not act: ${e.reason || e.status}` : x.allPoor ? "applied; all candidates poor" : e.status };
  }
function triggerText(t) {
    if (t.escape) {
      const tried = (t.escape.blocked || []).map(b => `alt${b.index} ${b.reason}${b.detail ? ` (${b.detail})` : ""}`).join(", ");
      return t.escape.chosen === null ? `escape blocked: ${tried || "no alternative"}` :
        `escape alt${t.escape.chosen} ${t.escape.mode}${Number.isFinite(t.escape.heading) ? ` hdg ${t.escape.heading}` : ""}` +
        `${t.escape.bodyId ? ` ${t.escape.bodyId}` : ""}${tried ? `; skipped ${tried}` : ""}` +
        `${t.escape.ranking?.reason ? `; ${t.escape.ranking.reason}` : ""}` +
        (Object.keys(t).length > 1 ? `; ${triggerText({ ...t, escape: undefined })}` : "");
    }
    if (t.driveHeat) return `drive heat ${t.driveHeat.peakHeat} ≥ ${t.driveHeat.heatAbove} on emergency flight` +
      `${Number.isFinite(t.driveHeat.nextMinuteRisk) ? ` (next-minute burnout risk ${Math.round(t.driveHeat.nextMinuteRisk * 1000) / 10}%)` : ""}` +
      `${t.heatGuard?.action ? `; ${t.heatGuard.action === "rated" ? "same flight at rated power" : "coast fallback"}` : ""}` +
      `${t.heatGuard?.tried?.length ? `; tried ${t.heatGuard.tried.join(", ")}` : ""}`;
    if (t.savedFlight) return `withdrawal saved ${t.savedFlight}`;
    if (t.return) return `return ${t.return.reason || ""}`.trim();
    if (Number.isFinite(t.awaySeconds)) return `away ${t.awaySeconds}s`;
    if (Number.isFinite(t.drainPerSecond)) return `shield ${t.shield} draining ${t.drainPerSecond}/s, empty in ${t.secondsToEmpty}s < ${t.below}s`;
    if (Number.isFinite(t.shield)) return `shield ${t.shield} < ${t.below}`;
    if (Number.isFinite(t.hpLoss)) return `hp loss ${t.hpLoss}`;
    return "";
  }
function captainCoverage(view, command, baseline) {
    const s = view.source;
    if (view.scope !== "commander" || ["deployment", "complete"].includes(s.phase)) return null;
    const alive = view.own.filter(ship => ship.alive !== false && (!ship.inventory || ship.inventory.some(m => m.hp > 0)));
    const counts = { reflex: 0, md1: 0, captainWake: 0, captainDefault: 0, held: 0, none: 0 }, gaps = [];
    const rows = alive.map(ship => {
      const drafted = (command || s.ownPending || {}).groups?.find(g => g.shipIds?.includes(ship.id) && g.captain)?.captain;
      const program = drafted || ship.captain?.program;
      const available = ship.officerRouting?.available || ship.captain?.lastDecision?.routing?.available;
      const cls = deps.CaptainOrders.programClass(program, { compilation: drafted ? undefined : ship.captain?.compilation, installed: !drafted,
        conversation: available?.conversation });
      const watch = ["md1-watch", "prose-pending-compile"].includes(cls.tier);
      const cappedUntil = !drafted ? ship.captain?.coalescedWake?.availableAt : null;
      const tiers = [];
      const live = deps.CaptainOrders.liveCoverage(program, ship);
      if (live.eligible) { counts.reflex++; tiers.push("reflex"); }
      const held = cls.tier === "hold", defaultCaptain = cls.tier === "captain-default";
      if (held) { counts.held++; tiers.push("hold/no-captain"); }
      if (!held && watch && available?.choice !== false) { counts.md1++; tiers.push("MD-1"); }
      if (!held && !defaultCaptain && (cls.exceptionFallback || watch && available?.conversation !== false) && !(cappedUntil > view.time)) { counts.captainWake++; tiers.push("captain-wake"); }
      if (defaultCaptain) { counts.captainDefault++; tiers.push("captain-default"); }
      if (!tiers.length) { counts.none++; gaps.push(ship.id); }
      if (cappedUntil > view.time) gaps.push(ship.id);
      return { shipId: ship.id, tiers: tiers.length ? tiers : ["none"], live,
        tier: cls.tier, program: compactPolicy(program, { compilation: drafted ? undefined : ship.captain?.compilation,
          installed: !drafted, conversation: available?.conversation }), compile: drafted ? cls.compile : ship.captain?.compilation?.status || "installed", installedAt: ship.captain?.installedAt ?? null,
        ...(drafted ? { draft: true } : {}), ...(cappedUntil > view.time ? { wakeCappedUntil: cappedUntil } : {}),
        ...(available ? {} : { availability: "unknown" }) };
    }).sort((a, b) => a.shipId.localeCompare(b.shipId));
    const signature = JSON.stringify(rows), unchanged = baseline?.captainCoverage === signature;
    const tierNames = { reflex: "reflex", md1: "MD-1", captainWake: "captain-wake", captainDefault: "captain-default", held: "hold/no-captain", none: "none" };
    const byTier = Object.fromEntries(Object.entries(tierNames).filter(([key]) => counts[key])
      .map(([key, name]) => [key, rows.filter(r => r.tiers.includes(name)).slice(0, 16).map(r => r.shipId)]));
    const omittedByTier = Object.fromEntries(Object.keys(byTier).filter(key => counts[key] > 16).map(key => [key, counts[key] - 16]));
    const consequences = {
      reflex: "reflex: named contingencies only on their triggers; otherwise commander schedules continue",
      md1: "MD-1: chooses executable standing options; no executable option or eligible wake means no call",
      captainWake: "captain-wake: eligible own-receiver wake; actions after 5s/tool round, separate routine/urgent allowances",
      captainDefault: "captain-default: no reflexes armed; no standing orders; only after first damage/material own-receiver event, with no commander intent; actions after 5s/tool round, urgent reserve independent of routine",
      held: "hold/no-captain: no model wakes; only explicitly armed reflexes can change commander schedules",
      none: "none: no reflexes or model responses; commander orders continue",
    };
    const coverage = { counts: { reflex: counts.reflex, md1: counts.md1, captainWake: counts.captainWake, none: counts.none,
      ...(counts.captainDefault ? { captainDefault: counts.captainDefault } : {}), ...(counts.held ? { held: counts.held } : {}) },
      byTier, ...(Object.keys(omittedByTier).length ? { omittedByTier } : {}),
      shipIds: [...new Set(gaps)].sort().slice(0, 16), ...(new Set(gaps).size > 16 ? { omitted: new Set(gaps).size - 16 } : {}),
      ...(rows.some(r => r.availability === "unknown" && r.tiers.some(t => ["MD-1", "captain-wake"].includes(t))) ?
        { providerAvailability: "Unknown; tiers describe installed routing, not live provider health." } : {}),
      ...(unchanged ? { unchanged: true } : { line: `Coming window: ${Object.keys(byTier).map(key => `${counts[key]} ${consequences[key]}`).join(". ")}.` }),
      ...(rows.some(r => r.wakeCappedUntil) ? { capped: rows.filter(r => r.wakeCappedUntil).map(r => [r.shipId, r.wakeCappedUntil]).slice(0, 6) } : {}) };
    Object.defineProperty(coverage, "signature", { value: signature });
    return coverage;
  }
function captainHardwareAdvisory(view, context = {}) {
    if (view.scope !== "commander" || view.source.phase !== "planning") return null;
    const { command = {} } = context;
    const projected = deps.Commands.projectTopology(view.own, command);
    const rows = projected.filter(s => s.alive !== false && s.inventory?.some(m => m.hp > 0)).flatMap(ship => {
      const groups = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
      const program = stagedProgram(ship, groups), live = deps.CaptainOrders.liveCoverage(program, ship);
      if (!live.degraded) return [];
      const correctiveCall = pruneCaptainCall(view, ship.id, context);
      return [{ shipId: ship.id, code: "CAPTAIN_COVERAGE_DEGRADED",
        eligible: live.eligible, prepared: live.prepared,
        unavailable: live.unavailable.slice(0, 2).map(r => ctx.pick(r, ["id", "reason"])),
        omitted: Math.max(0, live.unavailable.length - 2),
        ...(correctiveCall ? { correctiveCall } : {}),
        inspect: { kind: "ship", id: ship.id, facet: "effective-captain" } }];
    });
    return rows.length ? { mustSee: true, rows: rows.slice(0, 3), omitted: Math.max(0, rows.length - 3),
      recovery: "Review the suggested prune or retask, then validate/seal. Restoring hardware re-admits retained branches; suggestions issue no orders." } : null;
  }
function officerFailures(view) {
    const report = view.source.turnReport?.captainAttention || {}, rows = new Map();
    for (const [shipId, row] of Object.entries(report)) {
      const ship = view.own.find(s => s.id === shipId);
      if (!ship || ship.alive === false || !ship.inventory?.some(m => m.hp > 0) || !currentOfficerResult(view, ship, row)) continue;
      rows.set(shipId, { shipId,
      ...ctx.pick(row, ["error", "status", "count", "lastAt", "inputBytes", "limitBytes", "omitted", "rewakeAt"]),
      ...(row.diagnostic ? { diagnostic: ctx.clone(row.diagnostic), why: responseDiagnosticText(row.diagnostic) } : {}),
      ...(row.issue ? { issue: ctx.pick(row.issue, ["code", "path", "message"]) } : {}),
      recovery: row.recovery || row.issue?.recovery || officerRecovery[row.error] || "Inspect officers for this hull; standing orders were retained." });
    }
    for (const ship of view.own) {
      if (ship.alive === false || !ship.inventory?.some(m => m.hp > 0) || rows.has(ship.id)) continue;
      const attention = captainAttention(ship, view), last = officerFailureDecision(ship, view) || {};
      const doctrineError = ship.doctrineState?.error || ship.captain?.doctrineState?.error;
      if (!attention && !last.status && !last.error && !doctrineError) continue;
      const code = attention ? "attention" : last.error?.code || doctrineError?.code || null;
      rows.set(ship.id, { shipId: ship.id, error: code, status: last.status || null, lastAt: last.time ?? null,
        ...ctx.pick(last.error, ["inputBytes", "limitBytes"]),
        ...(last.error?.issues?.[0] ? { issue: ctx.pick(last.error.issues[0], ["code", "path", "message"]) } : {}),
        ...(last.error?.diagnostic ? { diagnostic: ctx.clone(last.error.diagnostic), why: responseDiagnosticText(last.error.diagnostic) } : {}),
        recovery: last.error?.recovery || last.error?.issues?.[0]?.recovery || officerRecovery[code] ||
          "Inspect officers for this hull; standing orders were retained." });
    }
    return [...rows.values()].sort((a, b) => String(a.shipId).localeCompare(String(b.shipId)))
      .map(row => ({ ...row, inspect: { kind: "officers", id: row.shipId } }));
  }
function consultation(program, conversation) {
    const watch = program?.watch;
    const shield = (program?.responses?.some(r => r.when === "shield-low") ? " shield-low responses fire once below shieldBelow; readiness follows the displayed re-arm gate (default: five percentage points above it on the same basis)." : "") +
      (program?.responses?.some(r => r.when === "shield-draining") ? " shield-draining responses fire once when own shield charge would empty within secondsToEmpty at its drain rate since the previous review, and re-arm when it would not." : "") +
      (program?.responses?.some(r => r.when === "coverage-loss") ? " coverage-loss responses are checked at every own review and fire at the first one after delivered fire or damage finds raised facing cover below coverageBelow." : "");
    if (textOnly(program)) return "No watch installed; set_captain_orders enables automatic compilation when a captain is available.";
    const budget = " MD-1 defaults to 10 calls per hull per own turn, with 3 protected for configured reserve signals.";
    if (!watch) return `Prepared responses run first. ${conversation ? "MD-1 reviews unhandled material events and can escalate to Luna within the existing wake budget." + budget : "Otherwise, standing orders continue."}${shield}`;
    return `Reflexes first. Decision1 reviews on material changes and every ${deps.CaptainOrders.watchDecisionSeconds(program)}s while an ongoing trigger stays live (watch.decisionSeconds: 15–600 s); no executable option or eligible wake means no MD-1 request.${budget} Prose compiles during planning (150s wall, zero simulated time); validate then seal the recorded result. Execution captain actions cost5s/tool round (10 rounds). Default rolling60s allowances per hull: routine1, urgent2, separate; failures spend their lane. Standing orders run meanwhile; failures retain them.${shield}`;
  }
function captainStatus(view, ship, command, detail = false) {
    const captain = ship.captain || {}, program = captain.program ?? (view.scope === "receiver" ? view.source.standingOrders : undefined);
    const route = ship.officerRouting || captain.lastDecision?.routing;
    const doctrineState = ship.doctrineState ?? captain.doctrineState;
    const doctrines = deps.CaptainOrders.doctrineSummaries(program, doctrineState);
    const next = draftedCaptain(ship, command), draft = next?.policyChanged || next?.briefingStaged ? next.program : null;
    const draftDoctrines = deps.CaptainOrders.doctrineSummaries(draft, next?.policyChanged ? undefined : doctrineState);
    const last = captain.lastDecision, readiness = responseReadiness(ship), failed = officerFailureDecision(ship, view);
    const error = ship.doctrineState?.error || captain.doctrineState?.error || failed?.error;
    const installed = program?.mode === "hold" ? "hold/no-captain" : ship.officerRouting?.mode === "captain-default" ? "captain-default" : program?.watch ? (watchActive(program.watch) ? "watch" : "inactive-watch") :
      program?.responses?.length || doctrines.length ? "deterministic" : textOnly(program) ? "text-only" : "core-only";
    return { orders: (program?.orders || "").slice(0, 120), preset: program?.preset || null,
      ...(doctrines.length ? { doctrines } : {}),
      ...(program?.briefing ? { briefing: { text: program.briefing.slice(0, 160), omittedCharacters: Math.max(0, program.briefing.length - 160),
        inspect: { kind: "officers", id: ship.id, facet: "directive" } } } : {}),
      notices: [...(captain.decisions || []).filter(d => d.status === "dropped").slice(-1),
        ...(last?.routing?.suppressedWake ? [last] : [])].map(e => officerNotice(ship, e)).filter(Boolean),
      policy: captainPolicy(view, ship), ...(readiness.length ? { responses: readiness } : {}),
      ...(captain.wakeBudget || ship.captainWakeBudget ? { wakeBudget: captain.wakeBudget || ship.captainWakeBudget } : {}),
      ...(captain.md1Budget || ship.captainMd1Budget ? { md1Budget: captain.md1Budget || ship.captainMd1Budget } : {}),
      ...(program ? { owners: deps.Commands.ownerView(ship, null, program).lines } : {}),
      ...(detail ? { consulted: consultation(program, route?.available?.conversation),
        policyCard: deps.CaptainOrders.compactPolicyCard(program, { installed: true, compilation: captain.compilation, doctrineState,
          conversation: route?.available?.conversation }) } : {}),
      ...(failed || error ? { failure: { code: error?.code || failed?.status,
        ...(error?.diagnostic ? { why: responseDiagnosticText(error.diagnostic) } : {}),
        ...(captain.coalescedWake?.failure ? { rewakeAt: captain.coalescedWake.availableAt, consecutive: captain.coalescedWake.failures } : {}),
        recovery: error?.recovery || error?.issues?.[0]?.recovery || officerRecovery[error?.code] ||
          "Inspect officers history; standing orders were retained." } } : {}),
      installed, ...(Number.isFinite(captain.installedAt) ? { installedAt: captain.installedAt } : {}),
      ...(captain.compilation ? { compile: detail ? captain.compilation : captain.compilation.status } : {}),
      drafted: draft ? { status: "not-installed", orders: draft.orders.slice(0, 120),
        ...(draft.briefing ? { briefing: draft.briefing.slice(0, 160), omittedBriefingCharacters: Math.max(0, draft.briefing.length - 160) } : {}),
        ...(draftDoctrines.length ? { doctrines: draftDoctrines } : {}),
        preset: draft.preset || null, watch: !!draft.watch, ...programSummary(draft, { conversation: route?.available?.conversation === true }) } : null,
      routing: { ...ship.officerRouting, ...(ship.officerRouting?.lastReason ? { lastReason: routingWhy(ship.officerRouting.lastReason, program) } : {}),
        available: route?.available || null,
        ...(detail ? { tiers: [...(program?.responses?.length ? ["reflex"] : []),
          ...(program?.watch && route?.available?.choice !== false ? ["MD-1"] : []),
          ...(program?.watch && route?.available?.conversation !== false ? ["captain-wake"] : [])],
          ...(captain.coalescedWake ? { wakeCappedUntil: captain.coalescedWake.availableAt } : {}) } : {}),
        basis: ship.officerRouting?.availabilityBasis || (last?.routing ? "last-recorded-policy" : "unknown"),
        installed: program?.watch ? "Decision1/captain" : "deterministic",
        lastInvoked: { choice: !!(route?.choiceInvoked || route?.lastInvoked?.choice),
          conversation: !!(route?.conversationInvoked || route?.lastInvoked?.conversation) } },
      last: last ? { at: last.time, officer: last.decision?.officer || "core",
        status: last.status, why: routingWhy(last.decision?.reason || last.routing?.reason || last.error?.code || "", program).slice(0, 160) } : null,
      options: last?.routing?.catalogue ? { offered: last.routing.catalogue.offered.length,
        omitted: last.routing.catalogue.omitted.slice(0, 3), omittedReasons: Math.max(0, last.routing.catalogue.omitted.length - 3) } : null,
      recent: (captain.decisions || []).slice(-3).map(d => ({ at: d.time, officer: d.officer, status: d.status,
        why: routingWhy(d.reason || "", program).slice(0, 120), ...(d.routing?.wakeConditions ? { wakes: d.routing.wakeConditions.map(w => w.id) } : {}) })),
      inspect: { kind: "officers", id: ship.id, facet: "history" } };
  }
function captainOwnState(view) {
    const ship = view.own[0];
    if (!ship) return null;
    const rounded = (n, digits = 3) => ctx.finite(n) ? Number(n.toFixed(digits)) : null;
    const modules = (ship.inventory || []).filter(m => m.hp > 0);
    const drives = modules.filter(m => m.type === "drive" && !ctx.finite(m.burnedOutAt)).length;
    const headings = new Map(), shields = [];
    for (const module of modules) {
      if (!["sensor", "shield", "laser", "deceiver"].includes(module.type)) continue;
      const settings = deps.Commands.moduleSettings(ship, module);
      if (settings.mode === "off") continue;
      const row = { type: module.type, ...ctx.pick(settings, ["mode", "active", "enabled", "strategy", "targetId"]),
        headingRad: rounded(settings.heading, 4), widthRad: rounded(settings.width, 4) };
      const key = JSON.stringify(row), group = headings.get(key) || { ...row, moduleIds: [] };
      group.moduleIds.push(module.id); headings.set(key, group);
      if (module.type === "shield") shields.push({ moduleId: module.id, hp: rounded(module.hp),
        charge: rounded(module.shieldCharge), capacity: module.shieldCapacity ?? view.rules.shieldCapacity ?? null,
        headingRad: row.headingRad, widthRad: row.widthRad, enabled: settings.enabled !== false });
    }
    const hardware = new Map();
    for (const module of ship.inventory || []) {
      const row = hardware.get(module.type) || { type: module.type, modules: 0, operational: 0 };
      row.modules++; if (module.hp > 0) row.operational++;
      hardware.set(module.type, row);
    }
    return { id: ship.id, layer: ship.layer, positionKm: [rounded(ship.x, 1), rounded(ship.y, 1)],
      velocityKmS: [rounded(ship.vx), rounded(ship.vy)],
      hp: rounded(ship.hp ?? (ship.inventory?.every(m => ctx.finite(m.hp)) ? ship.inventory.reduce((n, m) => n + m.hp, 0) : null)),
      maxHp: rounded(ship.maxHp ?? (ship.inventory?.every(m => ctx.finite(m.maxHp)) ? ship.inventory.reduce((n, m) => n + m.maxHp, 0) : null)),
      ratedAccelerationKmS2: ctx.finite(ship.mass) && ship.mass > 0 ? rounded(deps.Physical.driveRatedForce(drives) / ship.mass, 4) : null,
      cargo: ctx.cargoMargins(ctx.captureSlots(view, ship)), hardware: [...hardware.values()],
      flight: ship.flight, progress: ship.flightProgress ?? null,
      capture: ship.captainClocks?.capture || view.source.own?.captainClocks?.capture || [],
      shieldBanks: shields, activeModuleHeadings: [...headings.values()] };
  }
function situation(view, context = {}) {
    const degradedCoverage = captainHardwareAdvisory(view, context);
    const s = view.source;
    const md1Budget = view.scope === "commander" ? md1BudgetNotices(view) : null;
    const reportWarnings = s.turnReport?.notices?.filter(n => n.type !== "captain-doctrine-log" && !ctx.squadronBlockEventTypes.includes(n.type)) || [];
    const doctrineLogs = doctrineNotices(s.turnReport), squadronNotices = ctx.squadronBlockNotices(s.turnReport);
    const coverage = view.scope === "commander" && s.phase === "planning" ?
      deps.Commands.orderCoverage(view.own, context.command || s.ownPending || {}, view.time, [], view) : null;
    const targets = new Set(view.own.map(ctx.active).flatMap(f => [f.contactId, f.cargoId]).filter(Boolean));
    const distance = c => Math.min(Infinity, ...view.own.filter(o => o.layer === c.layer && ctx.finite(c.x) && ctx.finite(c.y))
      .map(o => Math.hypot(o.x - c.x, o.y - c.y)));
    const contacts = view.contacts.filter(c => ctx.contactState(view, c) === "current" ||
      view.scope === "commander" && ctx.contactState(view, c) === "aging").sort((a, b) => Number(targets.has(b.id)) - Number(targets.has(a.id)) ||
      distance(a) - distance(b) || String(a.id).localeCompare(String(b.id)));
    const picture = view.scope === "commander" ? ctx.fleetPicture(view) : null;
    const current = picture?.rows.filter(c => ["current", "aging"].includes(c.status));
    const bodies = view.bodies;
    const bodyRows = bodies.map(b => ctx.surveyRow(view, b));
    const flagsById = new Map(view.own.map(s => [s.id, attentionKinds(s, view)]));
    const ownPriority = [...view.own].sort((a, b) => {
      const aFlags = flagsById.get(a.id), bFlags = flagsById.get(b.id);
      for (const flag of ["failed", "officer", "recovery", "idle-drift", "fire-control", "capture-stalled", "capture-risk", "cargo", "task-review"]) {
        const delta = Number(bFlags.includes(flag)) - Number(aFlags.includes(flag));
        if (delta) return delta;
      }
      return String(a.id).localeCompare(String(b.id));
    });
    const bins = regions(view).filter(b => b.current), fireWarnings = ctx.shieldFireWarnings(view), engagement = ctx.engagementSummary(view);
    const captureWarning = view.scope === "receiver" ? ctx.captureBlockageWarning(view) : null;
    const captureReports = view.scope === "receiver" ? Object.values(s.intelligence?.captureStatus || {})
      .sort((a, b) => b.epoch - a.epoch).map(row => ({ ...ctx.pick(row, ["shipId", "moduleId", "bodyId", "status", "blocked", "epoch"]),
        scope: ctx.currentBubbleCaptureReport(view, row) ? "shared-bubble" : row.shipId === view.own[0]?.id ? "own-report" : "off-bubble",
        label: row.blocked ? "last reported blocked" : `last reported ${row.status}` })) : [];
    const squadrons = view.scope === "commander" && s.phase !== "deployment" && squadronRollup(view, context);
    const result = { ...(outcomeSummary(s) ? { result: outcomeSummary(s) } : {}),
      schemaVersion: 1, snapshotId: ctx.snapshot(view), scope: view.scope, epoch: view.time,
      ...(squadrons ? { squadrons } : {}),
      ...(view.scope === "commander" && s.wakeRules ? { wakes: WakeRules.counts(s.wakeRules) } : {}),
      // The bounded board briefing already leads notices with ownDamage; non-board commander situations surface it first.
      ...(view.scope === "commander" && context.board !== true && lossesSinceBoundary(view) ? { lossesSinceBoundary: lossesSinceBoundary(view) } : {}),
      ...(view.scope === "commander" && ctx.securingProgress(view)?.marginTrend ? { securingMargin: (({ bodyId, marginSeconds, marginTrend }) =>
        ({ bodyId, marginSeconds, ...marginTrend }))(ctx.securingProgress(view)) } : {}),
      // Relic Run's informational clock lives only in the decision brief; skirmish securing can need escalation here.
      ...(view.scope === "commander" && ctx.secureSkirmish(view.source.scenario?.id) ? (clock => clock ? { objectiveClock: { ...ctx.pick(clock, ["level", "line"]),
        ...(ctx.objectiveWarning(view, clock) ? { warning: ctx.objectiveWarning(view, clock) } : {}) } } : {})(ctx.objectiveClock(view, context)) : {}),
      ...(coverage ? { orderCoverage: { total: coverage.total, addressed: coverage.addressed,
        ...(coverage.postReconfiguration ? { postReconfiguration: coverage.postReconfiguration } : {}),
        awaitingCount: coverage.unaddressed.length, idleCount: coverage.idle.length,
        unaddressed: coverage.unaddressed.slice(0, 32).map(row => row.shipId),
        idle: coverage.idle.slice(0, 32).map(row => row.shipId),
        idleContinuedCount: coverage.idleContinued.length, activeContinuedCount: coverage.activeContinued.length,
        idleContinued: coverage.idleContinued.slice(0, 32), activeContinued: coverage.activeContinued.slice(0, 32),
        held: coverage.held.slice(0, 32).map(row => row.shipId),
        omitted: { unaddressed: Math.max(0, coverage.unaddressed.length - 32), idle: Math.max(0, coverage.idle.length - 32),
          idleContinued: Math.max(0, coverage.idleContinued.length - 32), activeContinued: Math.max(0, coverage.activeContinued.length - 32),
          held: Math.max(0, coverage.held.length - 32) },
        recovery: { tool: "draft_edit", snapshotId: ctx.snapshot(view),
          continue: coverage.unaddressed.slice(0, 32).map(row => row.shipId) } } } : {}),
      ...(view.rules.signalPropagation === "instant-v1" ? { experiment: view.rules.experiment, signalPropagation: "instant-v1" } : {}),
      ...(view.rules.signalStrategy ? { signalStrategy: view.rules.signalStrategy } : {}),
      units: "local km, km/s, s, rad; cross-layer distances require public gateway routes", phase: s.phase ?? "execution",
      ...(ctx.finite(s.timeLimit ?? view.rules.timeLimit) ?
        { timeLimit: s.timeLimit ?? view.rules.timeLimit, timeRemaining: Math.max(0, (s.timeLimit ?? view.rules.timeLimit) - view.time) } : {}),
      ...(s.phase === "complete" ? { outcome: s.outcome ?? null } : {}),
      ...(s.turn !== undefined ? { turn: s.turn } : {}),
      ...(view.scope === "commander" ? { cadence: s.decisionCadence ?? null,
        ...(ctx.sensorCueSummary(view) ? { sensorCues: ctx.sensorCueSummary(view) } : {}),
        limits: s.commandLimits ?? null, score: s.objectives ?? null,
        ...(s.clock ? { clock: s.clock, ownLosses: s.ownLosses } : {}),
        ...(s.outcome ? { outcome: ctx.pick(s.outcome, ["winner", "reason", "message", "time", "concededBy", "score", "materialScore", "materielDestroyed", "opposingMaterielDestroyedBy", "lossesBySide", "lossCauseDisclosure", "ranking"]) } : {}),
        commit: { submitted: !!s.submitted, resolving: !!s.resolving },
        ...(captainCoverage(view, context.command, context.baseline) ? { captainCoverage: captainCoverage(view, context.command, context.baseline) } : {}) } : {}),
      ...(view.publicRelicSites?.length ? { publicRelicSites: view.publicRelicSites } : {}),
      ships: ownPriority.slice(0, 12).map(ship => ({ ...compactMission(view, ship),
        captain: Object.fromEntries(Object.entries(captainStatus(view, ship, context.command))
          .filter(([, value]) => value !== null && value !== "" && (!Array.isArray(value) || value.length))),
        captainAuthority: deps.CaptainOrders.autonomySummary(ship).line,
        ...(view.scope === "commander" ? (report => report.rows.length ? { captainTriggerMisses: report } : {})
          (captainTriggerReport(view, ship, 1)) : {}),
        ...(ship.captain?.capabilityRecovery?.status === "terminated" ?
          { captainCapabilityLoss: ctx.pick(ship.captain.capabilityRecovery, ["missing", "fallback"]) } : {}) })),
      ...(context.board && view.scope === "commander" ? {} : ctx.cargoBrief(view, context)),
      survey: bodyRows.filter(r => r.status !== "unknown" || r.localSearch || r.qualified).slice(0, 16).map(r => ({
        ...ctx.pick(r, ["bodyId", "status", "evidenceSpan", "requiredEvidenceSeconds", "qualified", "localSearch", "age"]),
        ...(ctx.finite(r.evidenceSeconds) ? { evidenceSeconds: Number(r.evidenceSeconds.toPrecision(5)) } : {}),
      })),
      contacts: (picture ? current.slice(0, 3).map(c => ctx.fleetContactRow(view, c)) : contacts.slice(0, 3).map(c => ctx.contactRow(view, c)))
        .map(c => ({ ...ctx.pick(c, ["id", "kind", "layer", "epoch", "exposureAt", "receivedAt", "deliveredAt", "age",
        "stateEpoch", "measurementEpoch", "measurementAgeSeconds", "x", "y", "vx", "vy", "positionSigma", "velocitySigma", "wedge", "evidenceAge", "stale", "status", "origin"]),
        ...(c.crossFix ? { crossFix: c.crossFix, provenance: c.provenance } : {}),
        ...(picture ? ctx.pick(c, ["commandable", "association", "receivers", "receiverHypotheses", "designationTargets",
          "designationAddressCount", "hypothesisAges", "ageRangeSeconds", "addresses", "lineage", "estimateSpreadKm", "fireControl",
          "weaponEvidence", "omittedWeaponReceivers", "weaponEvidenceDetails", "details"]) : {}),
        motionModel: c.kind === "bearing" ? "bearing-only" : [c.vx, c.vy, c.epoch].every(ctx.finite) ?
          "constant-velocity-estimate-not-a-bound" : "reported-position-velocity-unknown" })),
      ...(picture ? { contactPicture: { current: picture.counts.current, ...picture.counts, shown: Math.min(3, current.length),
        omittedCurrent: Math.max(0, picture.counts.current - Math.min(3, picture.counts.current)),
        omittedRecent: Math.max(0, current.length - 3), currentWindowSeconds: 10, staleAfterSeconds: 180,
        currentPage: { kind: "contact", facet: "picture" }, exactReceiverPages: { kind: "contact", facet: "full" },
        history: { kind: "contact", facet: "history" },
        meaning: "Current≤10s; aging>10–180s, not current. Shared evidence once, not fused tracks or hull counts. Stale/unknown: history." } } :
        { contactHistory: { ...view.contacts.reduce((counts, c) => {
          counts[ctx.contactState(view, c)]++; return counts;
        }, { current: 0, aging: 0, stale: 0, unknown: 0 }), currentWindowSeconds: 10, staleAfterSeconds: 180,
        inspect: { kind: "contact", facet: "history" }, meaning: "Retained receiver hypotheses, not physical hulls." } }),
      regions: bins.slice(0, 6),
      spatial: { currentHypotheses: bins.reduce((n, b) => n + (b.current || 0), 0),
        nearOwnCount: bins.reduce((n, b) => n + b.nearOwnCount, 0), nearOwnRange: view.rules.engagementRange ?? 2000,
        meaning: "Fresh delivered track/hypothesis records only, not physical enemy counts. Same-layer reported/CV ranges, not bounds; bearing ranges unknown." },
      notices: { ...ctx.pick(s, ["transitionFailure", "urgent", "alerts", "hpLoss"]),
        ...(md1Budget?.total ? { md1Budget } : {}),
        ...(view.own.some(ship => ship.doctrineState?.error || ship.captain?.doctrineState?.error) ? {
          doctrineErrors: { rows: view.own.flatMap(ship => {
            const error = ship.doctrineState?.error || ship.captain?.doctrineState?.error;
            return error ? [{ ...error, shipId: ship.id }] : [];
          }) } } : {}),
        ...(degradedCoverage ? { captainCoverage: degradedCoverage } : {}),
        ...(ctx.receiverNoiseWarning(view) ? { receiverNoise: ctx.receiverNoiseWarning(view) } : {}),
        ...(ctx.hardwareCapabilityWarning(view) ? { hardwareCapability: ctx.hardwareCapabilityWarning(view) } : {}),
        ...(view.scope === "receiver" && ctx.sensorCoverageWarning(view) ? { sensorCoverage: { ...ctx.sensorCoverageWarning(view), scope: "own hull only; allied sensor settings are not delivered" } } : {}),
        ...(view.scope === "commander" && context.board !== true ? Object.fromEntries([["sensorCoverage", ctx.sensorCoverageWarning(view)], ["reserveReview", ctx.reserveReviewWarning(view)]]
          .filter(([, w]) => w).map(([k, w]) => [k, w.message])) : {}),
        ...(view.scope === "commander" && context.board !== true ? { idleOutbound: ctx.idleOutbound(view), noEffectiveOrders: ctx.noEffectiveOrders(view), driftingOrders: ctx.driftWarnings(view),
          ...(fo => fo.count ? { friendlyOcclusion: fo } : {})(ctx.friendlyOcclusion(view)),
          ...(ctx.sectorObstructionSummary(view) ? { beamLanes: ctx.sectorObstructionSummary(view) } : {}),
          ...(so => so.count ? { surfaceOverrides: so } : {})(ctx.surfaceOverrides(view)) } : {}),
        ...(engagement ? { engagement } : {}),
        ownDamage: ownDamageSummary(view),
        fireWarnings: fireWarnings.slice(0, 6), omittedFireWarnings: Math.max(0, fireWarnings.length - 6),
        ...(view.scope === "receiver" ? { events: s.events || [] } : {}),
        ...(captureReports.length ? { captureReports: { rows: captureReports.slice(0, 4), omitted: Math.max(0, captureReports.length - 4),
          basis: "Latest reported state per extractor, at its original epoch; not a live off-bubble reading.",
          inspect: { kind: "evidence", facet: "full" } } } : {}),
        ...(s.turnReport ? { previous: ctx.pick(s.turnReport, ["startTime", "endTime", "counts", "hardwareLoss"]),
          ...(doctrineLogs ? { doctrineLogs } : {}),
          ...(squadronNotices ? { squadronNotices } : {}),
          warnings: reportWarnings.slice(-8).map(n => ctx.pick(n, ["time", "type", "shipId", "bodyId", "status", "reason", "error", "inputBytes", "limitBytes",
            "code", "system", "id", "targetId", "fallback", "recovery"])),
          ...(view.scope === "commander" && officerFailures(view).length ? { officerAttention: officerFailures(view).slice(0, 6) } : {}),
          ...(view.scope === "commander" && captainTrace(view, 6, 4, true).rows.length ? { captainActivity: captainTrace(view, 6, 4, true) } : {}),
          omittedWarnings: (s.turnReport.omittedNotices || 0) + Math.max(0, reportWarnings.length - 8) } : {}),
        ...(s.rollout ? { rollout: { ...rolloutExplanation(view), ...ctx.pick(s.rollout, ["windowDuration", "windowsExecuted", "authorizedWindows"]),
          ...(s.rollout.notices ? { notices: s.rollout.notices.slice(0, 8), omittedNotices: Math.max(0, s.rollout.notices.length - 8) } : {}) } } : {}) },
      legend: "Prerequisites [actual,limit/required,met]; cargo [loaded,slots]; driveHeat [peak heat min, next-minute emergency burnout risk, burned-out drives]. Capture stages [travel,excavation,coupling,escape] in seconds: powered accel/brake travel via fastest public route (else current-speed reference), frozen targets, uncontested dwell, radial current-speed escape. Unknown is not zero. rangeRate<0 closes, not ETA. Display rounded; inspect exact.",
      counts: { ships: view.own.length, contactHypotheses: view.contacts.length, surveyBodies: bodies.length, regions: bins.length,
        meaning: "contactHypotheses are receiver-local tracks/bearings/reports, not enemy ships." },
      omitted: { ships: Math.max(0, view.own.length - 12), contacts: Math.max(0, (picture ? current.length : contacts.length) - 3),
        surveyBodies: bodies.length - Math.min(16, bodyRows.filter(r => r.status !== "unknown" || r.localSearch || r.qualified).length),
        regions: Math.max(0, bins.length - 6) },
      next: [{ kind: "ship" }, { kind: "survey" }, { kind: "map" }, { kind: "changes" }, { kind: "events", facet: "groups" },
        ...(contacts.length ? [{ kind: "region" }] : [])] };
    if (view.scope === "receiver" && !result.notices.ownDamage?.affectedShips) delete result.notices.ownDamage;
    if (view.scope === "receiver") return { schemaVersion: 1, snapshotId: ctx.snapshot(view), scope: "receiver", epoch: view.time,
      ...(captureWarning ? { mustSee: captureWarning } : {}),
      ships: [captainOwnState(view)], contacts: result.contacts, survey: result.survey, ...ctx.pick(result, ["mobileCargo"]),
      ...(result.notices ? { notices: Object.fromEntries(Object.entries(result.notices).filter(([, value]) =>
        value !== undefined && value !== null && (!Array.isArray(value) || value.length))) } : {}),
      contactHistory: ctx.pick(result.contactHistory, ["current", "aging", "stale", "unknown"]),
      omitted: ctx.pick(result.omitted, ["contacts", "surveyBodies"]), next: result.next };
    if (view.scope === "commander" && s.phase === "deployment") result.assembly = {
      ...ctx.assemblyBudget(view),
      ...(ctx.sectorObstructionSummary(view, context.plan) ? { beamLanes: ctx.sectorObstructionSummary(view, context.plan) } : {}),
      next: { kind: "map", facet: "deployment" },
      optionalExamples: { kind: "map", facet: "catalogue" } };
    if (view.scope === "commander" && s.phase === "planning" && context.board === true) {
      result.board = ctx.situationBoard(view, context);
      delete result.board.changes.values;
      if (!result.board.changes.total) delete result.board.changes.bySubject;
      delete result.board.changes.inspect.snapshotId;
      result.board.contacts = result.contacts.map(c => ctx.pick(c, ["id", "kind", "layer", "status", "measurementEpoch",
        "age", "evidenceAge", "x", "y", "positionSigma", "wedge", "crossFix", "provenance", "details"]));
      result.contactPicture.meaning = "Current≤10s; aging≤180s. Not hull counts; no distinct-ship estimate exists.";
      // contactPicture already carries the grouped evidence counts once.
      delete result.board.combat.enemyEvidenceGroups;
      // One board owns the planning summary. Exact missions/evidence remain in
      // named inspection rather than a second roster competing for attention.
      for (const key of ["ships", "survey", "contacts", "regions", "spatial", "legend"]) delete result[key];
      if (result.notices.previous) {
        result.notices.previous = ctx.pick(result.notices.previous, ["startTime", "endTime"]);
        result.notices.exactPreviousReport = { kind: "events", facet: "report" };
      }
      result.next = [{ kind: "board" }, { kind: "ship" }, { kind: "contact" }, { kind: "events", facet: "groups" }, { kind: "map" }];
      for (const site of result.board.sites) {
        const omitted = Object.entries({ tasks: site.ownTasks.length - 4, cargo: site.ownCargo.length - 2,
          losses: site.ownLosses.length - 2, enemyEvidence: site.enemyEvidence.length - 1 }).filter(([, n]) => n > 0);
        if (omitted.length) site.omitted = Object.fromEntries(omitted);
        site.ownTasks = site.ownTasks.slice(0, 4); site.ownCargo = site.ownCargo.slice(0, 2);
        site.ownLosses = site.ownLosses.slice(0, 2); site.enemyEvidence = site.enemyEvidence.slice(0, 1);
      }
      for (const group of result.board.hullGroups) {
        group.omitted = Math.max(0, group.ships.length - 1);
        group.ships = group.ships.slice(0, 1).map(h => ctx.pick(h, ["shipId", "cue", "noTaskSinceEpoch", "flightProgramSinceEpoch", "lastOrderChangeEpoch", "failure", "officerAttention", "inspect"]));
      }
      const attention = result.board.hullGroups.filter(g => g.attention.length).map(g => ({
        groupId: g.id, count: g.count, flags: g.attention, outside: g.outside, boundaryRatio: g.boundaryRatio,
        change: !context.baseline || context.baseline.omitted?.ships ? "baseline-unknown" :
          JSON.stringify((context.current?.ships || []).map(s => [s.id, s.state.navigationAttention])) ===
            JSON.stringify(context.baseline.ships.map(s => [s.id, s.state.navigationAttention])) ? "unchanged" : "changed",
        inspect: g.inspect }));
      result.board = { attention, ...result.board };
      result.board.changes.items = result.board.changes.items.map(c => ({
        ...ctx.pick(c, ["subject", "id", "field", "interpretation", "details"]),
        ...Object.fromEntries(["before", "after"].filter(k => c[k] === null || ["boolean", "number", "string"].includes(typeof c[k]))
          .map(k => [k, typeof c[k] === "string" ? c[k].slice(0, 120) : c[k]])) }));
      // Nominal coverage definitions and cruise assumptions are common values.
      result.board.coverageModel = result.board.sites[0]?.coverage.model ?? null;
      for (const site of result.board.sites) delete site.coverage.model;
      result.board.estimateBasis = "Current-speed geometric cruise, frozen bodies, instant steering/gateways; not ETA or guidance feasibility.";
      // The recovery list repeats unaddressed and snapshotId; the board states them once.
      if (result.orderCoverage?.recovery) result.orderCoverage.recovery = "draft_edit({snapshotId,continue:unaddressed})";
      for (const group of result.board.hullGroups) for (const ship of group.ships) delete ship.estimateBasis;
      // The reflex example is reference text (also in the set_captain_orders description); hull conditions come first.
      if (ctx.bytes(result) > 12000 && result.captainCoverage?.reflexExample) delete result.captainCoverage.reflexExample;
      while (ctx.bytes(result) > 12000) {
        if (result.board.contacts.length) {
          result.board.contacts.pop(); result.omitted.contacts++; result.contactPicture.omittedRecent++;
          result.contactPicture.shown--;
          result.contactPicture.omittedCurrent = Math.max(0, picture.counts.current -
            result.board.contacts.filter(c => c.status === "current").length);
          continue;
        }
        const group = [...result.board.hullGroups].reverse().find(g => g.ships.length);
        if (group) { group.ships.pop(); group.omitted++; continue; }
        const coverage = result.captainCoverage;
        if (coverage?.shipIds.length) { coverage.shipIds.pop(); coverage.omitted = (coverage.omitted || 0) + 1; continue; }
        const tier = Object.entries(coverage?.byTier || {}).find(([, ids]) => ids.length);
        if (tier) { tier[1].pop(); coverage.omittedByTier ||= {}; coverage.omittedByTier[tier[0]] = (coverage.omittedByTier[tier[0]] || 0) + 1; continue; }
        if (!result.board.combat.hulls.length) break;
        result.board.combat.hulls.pop(); result.board.combat.omittedHulls++;
      }
      return result;
    }
    // Optional collections shrink, never essential per-hull conditions. The index
    // remains explicit; named inspection recovers every omitted item.
    for (const [key, count] of [["contacts", "contacts"]]) {
      while (ctx.bytes(result) > 3900 && result[key].length > (picture ? 1 : 0)) {
        result[key].pop(); result.omitted[count]++;
      }
      if (picture) {
        result.contactPicture.shown = result.contacts.length;
        result.contactPicture.omittedCurrent = Math.max(0, picture.counts.current - result.contacts.filter(c => c.status === "current").length);
        result.contactPicture.omittedRecent = Math.max(0, current.length - result.contacts.length);
      }
      result.attention = attentionRollup(view.own, result.ships, flagsById);
    }
    if (result.notices.omittedWarnings) result.next.push({ kind: "events" });
    // A very large fleet is explicitly indexed rather than recursively expanded
    // by the model bridge. Whole rows remain available by stable ship ID.
    while (ctx.bytes(result) > 12000 && result.ships.length > 1) {
      result.ships.pop(); result.omitted.ships++;
      result.attention = attentionRollup(view.own, result.ships, flagsById);
    }
    return result;
  }
    return {
      acceptedStrikeReceipts, activeStrikeReview, activeStrikeSlotReview, armingEvidenceMeaning,
      attentionKinds, attentionRollup, boundaryReviewFacts, boundedInspectionRows, captainBriefings,
      captainAttention, captainCoverage, captainHardwareAdvisory, captainOwnState, captainPolicy, captainPolicyCard,
      captainPolicyProbe, captainStatus, captainTrace, captainTriggerReport, coalesceReviews,
      coalescedReviews, combatSummary, commanderDecisionBrief, commitmentLedger, compactCommitment,
      compactMission, compactNumbers, compactPolicy, compactSealReview, compileOutcome, concern,
      consultation, contactMotion, decisionBriefing, decisionReview, decisionSituation,
      decisionTurnBrief, draftedCaptain, effectiveCaptain, effectiveOrderOverview,
      firstPlanningGaps, flightLabel, guidanceRefreshExample, idleHullBrief, incomingBeams,
      incomingPayloadWarning, isStrikeExecutionReceipt, isSurfaceImpact, laserListWarning,
      lossesSinceBoundary, lostStrikePropulsion, materialReview, missingStandingGuidance, notDone,
      officerBoundary, officerFailing, officerFailureDecision, officerFailures, officerFlightForecast, officerNotice,
      officerPlanningSource, officerRecovery, officerRollout, operational,
      outcomeSummary, ownCombatHulls, ownDamageSummary, ownIncoming,
      ownStrikeExecution, ownStrikeOutcome, ownStrikeReceiptNotice, passiveRangeQualification,
      pauseOwners, payloadHypotheses, payloadSummary, planHazards, plannedDeparture, planSummary, planningSensing,
      policyActions, policyLine, previousReview, processWarnings, programPolicy, programSummary,
      projectStrikeReceipts, pruneCaptainCall, r1, regionId, regions, requiresCaptainBrief,
      resolvedPolicy, responseDiagnosticText, responseReadiness, responseTrace, responseTrigger,
      retainGuidanceRefresh, reviewSubjects, rolloutExplanation, routingWhy, savedPreviewStatus,
      sealReview, sensingStagnationWarning, shieldSummary, shieldTerm, situation,
      situationSummary, stagedProgram, strikeExecutionReceipts,
      strikeExecutionTypes, strikeFuseWarning, strikeReceiptAt, strikeReceiptFields,
      strikeReceiptIndex, strikeReceiptMeaning, tAt, taskInspection, taskOrderTable,
      terminalDecisionInput, terminalExplanation, terminalReasonText, textOnly, timeToThreat,
      triggerText, underFireWithoutRange, unrangedEvidence, unrangedOptions, unsealedDecision,
      updatePlanningMemory, urgentTargetExclusions, urgentTargetWarning, validationSummary,
      watchActive,
    };
  }
  return { create };
});
