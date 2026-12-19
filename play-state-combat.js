(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayStateCombat = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  function create(ctx, deps) {
function ownFire(view, ship, limit = 3, cursor = 0) {
    const report = ship.fireControl || view.source.turnReport?.ships?.[ship.id]?.fireControl;
    const ledger = ship.fireLedger, quality = ledger?.emissionQuality;
    // The side-wide counts cover every own event of the window, so a hull absent from ships fired zero pulses.
    const turn = view.source.turnReport;
    const turnCounts = turn?.ships?.[ship.id]?.counts || (turn?.counts && turn?.ships ? {} : null);
    const windowPulses = turnCounts && ctx.finite(turn?.startTime) ? turnCounts["combat-fire"] ?? 0 :
      ctx.finite(report?.pulsesEmitted) ? report.pulsesEmitted : null;
    if (!ledger && !(windowPulses > 0)) return { shipId: ship.id, windowPulses, lifetimePulses: null,
      targets: [], totalTargets: 0, next: null, detail: { kind: "ship", id: ship.id, facet: "fire-history" } };
    const stats = source => {
      if (!source) return null;
      const result = { pulsesRecorded: source.pulsesRecorded };
      for (const key of ["positionSigmaKm", "trackAgeSeconds", "predictedHitProbability"]) {
        const stat = source[key];
        result[key] = stat?.measured ? { mean: +(stat.sum / stat.measured).toPrecision(4),
          min: stat.min, max: stat.max, measured: stat.measured } : null;
      }
      return result;
    };
    const targets = new Map((ledger?.targets || []).map(t => [t.contactId, { contactId: t.contactId,
      lifetimePulses: t.pulsesEmitted, windowPulses: null, firstAt: t.firstFireAt, lastAt: t.lastFireAt }]));
    for (const t of (report?.targets || []).filter(t => t.pulsesEmitted > 0)) {
      const row = targets.get(t.contactId) || { contactId: t.contactId, lifetimePulses: null };
      if (ctx.finite(t.pulsesEmitted)) row.windowPulses = (row.windowPulses ?? 0) + t.pulsesEmitted;
      targets.set(t.contactId, row);
    }
    if (windowPulses === 0) for (const row of targets.values()) row.windowPulses = 0;
    const rows = [...targets.values()].sort((a, b) => (b.windowPulses || 0) - (a.windowPulses || 0) ||
      (b.lifetimePulses || 0) - (a.lifetimePulses || 0) || a.contactId.localeCompare(b.contactId));
    return { shipId: ship.id, window: [report?.startTime ?? view.source.turnReport?.startTime ?? null,
      report?.endTime ?? view.source.turnReport?.endTime ?? null], windowPulses,
      lifetimePulses: ctx.finite(ledger?.pulsesEmitted) ? ledger.pulsesEmitted : null,
      firstAt: ledger?.firstFireAt ?? null, lastAt: ledger?.lastFireAt ?? null, firedQuality: stats(quality),
      ...(quality ? { firstEmission: quality.first, lastEmission: quality.last } : {}),
      targets: rows.slice(cursor, cursor + limit).map(t => {
        const samples = quality?.targets.find(q => q.contactId === t.contactId);
        return { ...t, ...(samples ? { firedQuality: stats(samples), lastEmission: samples.last } : {}) };
      }),
      totalTargets: rows.length, omittedTargets: Math.max(0, rows.length - cursor - limit),
      historicalOmissions: { targetSegments: ledger?.omittedTargets ?? 0, pulses: ledger?.omittedPulses ?? 0,
        qualityTargetSegments: quality?.omittedTargetSegments ?? 0 },
      next: cursor + limit < rows.length ? { kind: "ship", id: ship.id, facet: "fire-history",
        cursor: cursor + limit, snapshotId: ctx.snapshot(view) } : null,
      meaning: "All targets. Own emission-time quality, not hits; null is unknown. A candidate's zero is not zero hull fire. Historical target IDs retain their emission provenance.",
      detail: { kind: "ship", id: ship.id, facet: "fire-history" } };
  }
function ownFireHeadlines(view, limit = 8) {
    const rows = view.own.filter(s => s.fireLedger || s.inventory?.some(m => m.type === "laser"))
      .map(s => ownFire(view, s, 0)).sort((a, b) => (b.windowPulses || 0) - (a.windowPulses || 0) ||
        (b.lifetimePulses || 0) - (a.lifetimePulses || 0) || a.shipId.localeCompare(b.shipId));
    if (!rows.some(r => r.lifetimePulses > 0 || r.windowPulses > 0)) return null;
    return { columns: ["shipId", "windowPulses", "lifetimePulses", "firstFireAt", "lastFireAt",
      "firedSigmaMeanKm", "firedOriginalAgeMeanSeconds", "firedPredictedHitProbabilityMean", "qualitySamples"],
      rows: rows.slice(0, limit).map(r => [r.shipId, r.windowPulses, r.lifetimePulses, r.firstAt, r.lastAt,
        r.firedQuality?.positionSigmaKm?.mean ?? null, r.firedQuality?.trackAgeSeconds?.mean ?? null,
        r.firedQuality?.predictedHitProbability?.mean ?? null, r.firedQuality?.pulsesRecorded ?? null]),
      total: rows.length, omitted: Math.max(0, rows.length - limit),
      meaning: "All targets, own emissions only; lifetime sampled quality at emission, not hits. Unknown is null. Per-target history/quality: ship fire-history." };
  }
function shieldLaserPlan(view, ship, command = {}, { shieldsOnly = false } = {}) {
    command ??= {};
    if (ship.alive === false) return null;
    const patches = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
    const exact = Object.assign({}, ...patches.map(p => p.moduleMissions));
    const system = type => Object.assign({}, ship.systems?.[type], ...patches.map(p => p.systems?.[type]));
    const settings = m => ({ ...ship.systems?.[m.type], ...(exact[m.id] === null ? null : m.mission),
      ...Object.assign({}, ...patches.map(p => p.systems?.[m.type])), ...exact[m.id] });
    const lasers = (ship.inventory || []).filter(m => m.type === "laser" && m.hp > 0).map(m => ({ id: m.id, ...settings(m) }))
      .filter(l => l.enabled);
    if (!lasers.length && !shieldsOnly) return null;
    const installedShields = (ship.inventory || []).filter(m => m.type === "shield" && m.hp > 0).map(m => {
      const s = settings(m);
      const linked = s.syncSystem === "laser" ?
        Object.assign({}, m.syncedLaserMission || ship.systems?.laser, ...patches.map(p => p.systems?.laser)) :
        system(s.syncSystem)?.groups?.find(g => g.id === s.syncGroupId) || system(s.syncSystem);
      const installed = (ship.inventory || []).some(h => h.type === s.syncSystem && h.hp > 0 &&
        (!linked?.moduleIds || linked.moduleIds.includes(h.id)));
      return { id: m.id, ...s, linked, installed };
    });
    const shields = installedShields.filter(s => s.enabled);
    const start = view.time, duration = command.duration ?? view.source.commandLimits?.defaultDuration ??
      view.rules.fixedPlanningWindow ?? view.rules.strategicTurn ?? 600;
    const end = start + duration * (command.continueWindows ?? 1), edges = new Set([start, end]);
    const on = (s, at) => !s || s.duty >= 1 || s.duty > 0 &&
      ((at - s.phase) % s.period + s.period) % s.period < s.period * s.duty - 1e-9;
    const addEdges = schedule => {
      if (!schedule || !(schedule.period > 0) || !(schedule.duty > 0 && schedule.duty < 1)) return;
      for (const offset of [0, schedule.period * schedule.duty]) {
        let at = schedule.phase + offset + Math.ceil((start - schedule.phase - offset) / schedule.period) * schedule.period;
        for (; at < end; at += schedule.period) if (at > start) edges.add(at);
      }
    };
    // A laser-linked sync-open shield is armed whenever its laser is enabled and lowers only
    // for that hull's actual pulses (pulseDuration per laserCadence at most); withheld fire keeps it raised.
    const pulseOpened = s => s.strategy === "sync-open" && s.syncSystem === "laser" && s.installed && !!s.linked?.enabled;
    const raised = (s, at) => {
      if (s.strategy === "cycle") return on(s.schedule, at);
      if (pulseOpened(s)) return true;
      if (s.strategy?.startsWith("sync-")) {
        const enabled = s.syncSystem === "laser" ? s.linked?.enabled :
          s.syncSystem === "sensor" ? s.linked?.mode !== "off" : s.linked?.effect !== "none";
        const active = s.installed && enabled && on(s.linked?.schedule ||
          (s.syncSystem === "sensor" ? { period: 2, duty: .85, phase: 0 } : null), at);
        return s.strategy === "sync-open" ? !active : active;
      }
      return true; // Steady ignores its stored schedule.
    };
    const intersects = (s, l) => {
      if (s.mode === "track" || l.mode !== "fixed" || ![s.heading, s.width, l.heading, l.width].every(ctx.finite)) return true;
      const angle = Math.atan2(Math.sin(s.heading - l.heading), Math.cos(s.heading - l.heading));
      return Math.abs(angle) <= (s.width + l.width) / 2;
    };
    for (const l of lasers) addEdges(l.schedule);
    for (const s of shields) {
      if (s.strategy === "cycle") addEdges(s.schedule);
      else if (s.strategy?.startsWith("sync-") && !pulseOpened(s)) addEdges(s.linked?.schedule ||
        (s.syncSystem === "sensor" ? { period: 2, duty: .85, phase: 0 } : null));
    }
    const pulseDuty = Math.min(1, (view.rules?.pulseDuration ?? .08) / (view.rules?.laserCadence ?? .8));
    return { lasers, shields, installedShields, operationalShields: installedShields.length, start, end, on, raised, pulseOpened, pulseDuty, intersects,
      patches, exact, times: [...edges].sort((a, b) => a - b) };
  }
function shieldFireWarnings(view, command = {}) {
    const warnings = [];
    for (const ship of view.own) {
      if (view.source.physics?.ownShieldBlocksFire === false) continue;
      const plan = shieldLaserPlan(view, ship, command);
      if (!plan?.shields.length) continue;
      const { lasers, shields, start, end, on, raised, pulseOpened, intersects } = plan;
      const times = plan.times, blocked = new Set();
      let eligibleSeconds = 0, compatibleSeconds = 0;
      for (let i = 1; i < times.length; i++) {
        const span = times[i] - times[i - 1], at = times[i - 1] + span / 2;
        for (const l of lasers) if (on(l.schedule, at)) {
          eligibleSeconds += span;
          const blockers = shields.filter(s => intersects(s, l) && raised(s, at) && !pulseOpened(s));
          if (!blockers.length) compatibleSeconds += span;
          for (const s of blockers) blocked.add(s.id);
        }
      }
      if (!blocked.size || !eligibleSeconds) continue;
      const fraction = Math.max(0, Math.min(1, compatibleSeconds / eligibleSeconds));
      const compatibility = fraction > 0 ? "partial" : "persistent";
      warnings.push({ code: "OWN_SHIELD_FIRE_OBSTRUCTION", reason: "own-shield-blocking",
        shipId: ship.id, path: "systems.shield", moduleIds: [...blocked],
        compatibility, compatibleFraction: fraction, raisedAtBoundary: shields.filter(s => raised(s, start) && !pulseOpened(s)).map(s => s.id),
        rollout: { start, end },
        basis: "Fraction of scheduled laser-module time clear of own shields where pointing arcs intersect; not a pulse/hit forecast. Track/auto pointing remains conditional.",
        message: fraction > 0 ?
          `Own shield timing permits ${Math.round(fraction * 100)}% of scheduled firing time where arcs intersect; partial obstruction.` :
          "Own shield timing persistently obstructs scheduled firing where arcs intersect.",
        recovery: "Use shield strategy:'sync-open', syncSystem:'laser' (it lowers only for actual pulses), or coordinate shield cycle/openings and facing. Review the protection tradeoff before sealing (see shieldCoverage in validate/preview).",
        alternatives: ["Link the shield to the laser with sync-open", "Coordinate shield duty and facing"] });
    }
    return warnings;
  }
function shieldCoverage(view, command = {}) {
    const rows = [];
    for (const ship of view.own) {
      const plan = shieldLaserPlan(view, ship, command);
      if (!plan || !plan.operationalShields) continue;
      const { lasers, shields, start, end, on, raised, pulseOpened, pulseDuty, times } = plan;
      const facing = s => s.mode === "track" ? "tracking" : !ctx.finite(s.width) || s.width >= 2 * Math.PI - 1e-6 ? "all-round" :
        ctx.finite(s.heading) ? `fixed ${s.heading.toFixed(2)} ±${(s.width / 2).toFixed(2)} rad` : "fixed (heading unknown)";
      const facings = new Map();
      for (const sh of shields) {
        const key = facing(sh);
        if (!facings.has(key)) facings.set(key, { facing: key, moduleIds: [], upSeconds: 0, upDuringFireSeconds: 0 });
        facings.get(key).moduleIds.push(sh.id);
      }
      let firingSeconds = 0, upSeconds = 0, coveredFiringSeconds = 0, pulseOpenSeconds = 0;
      const gaps = [], segments = [];
      for (let i = 1; i < times.length; i++) {
        const from = times[i - 1], span = times[i] - from, at = from + span / 2;
        if (!(span > 0)) continue;
        const firing = lasers.some(l => on(l.schedule, at)), up = shields.filter(sh => raised(sh, at));
        if (firing) firingSeconds += span;
        if (up.length) upSeconds += span;
        if (firing && up.length) coveredFiringSeconds += span;
        if (firing && up.length && up.every(pulseOpened)) pulseOpenSeconds += span * pulseDuty;
        for (const f of facings.values()) if (up.some(sh => f.moduleIds.includes(sh.id))) {
          f.upSeconds += span; if (firing) f.upDuringFireSeconds += span;
        }
        if (firing && !up.length) {
          const last = gaps.at(-1);
          if (last && Math.abs(last.to - from) < 1e-9) last.to = times[i]; else gaps.push({ from, to: times[i] });
        }
        const last = segments.at(-1);
        if (last && last.firing === firing && last.shieldsUp === up.length) last.to = times[i] - start;
        else segments.push({ from: from - start, to: times[i] - start, firing, shieldsUp: up.length });
      }
      if (!firingSeconds) continue;
      const window = end - start, uncovered = firingSeconds - coveredFiringSeconds;
      rows.push({ shipId: ship.id, rollout: { start, end }, lasers: lasers.length, operationalShields: plan.operationalShields,
        enabledShields: shields.length, firingFraction: firingSeconds / window, shieldUpFraction: upSeconds / window,
        fireCoveredFraction: coveredFiringSeconds / firingSeconds, uncoveredFireSeconds: uncovered,
        ...(pulseOpenSeconds > 0 ? { emissionOpening: { maxLoweredSeconds: pulseOpenSeconds, maxLoweredFraction: pulseOpenSeconds / window,
          pulseDuty, basis: "Linked sync-open shields lower only during actual laser pulses; this maximum assumes a pulse every cadence. Withheld fire keeps them raised; actual lowered time is pulses emitted × pulse duration." } } : {}),
        uncoveredFireWindows: gaps.length, ...(gaps.length ? { firstUncoveredAt: gaps[0].from,
          longestUncoveredSeconds: Math.max(...gaps.map(g => g.to - g.from)) } : {}),
        facings: [...facings.values()].slice(0, 4).map(f => ({ facing: f.facing, moduleIds: f.moduleIds,
          upFraction: f.upSeconds / window, upDuringFireFraction: f.upDuringFireSeconds / firingSeconds })),
        omittedFacings: Math.max(0, facings.size - 4),
        timeline: segments.slice(0, 8), omittedSegments: Math.max(0, segments.length - 8),
        basis: "Scheduled laser-module fire windows (any enabled laser on) versus own enabled shields raised by their strategy/schedule (laser-linked sync-open counts as raised apart from actual pulses; see emissionOpening); relative timeline seconds from the rollout start. Not a pulse, hit or incoming-fire forecast; facing is declared pointing, track facings follow targets." });
    }
    return rows;
  }
const SHIELD_TIMELINE_BASIS = "Exposure = scheduled share of the window with banks lowered, from own orders only. It is not survivability or a damage forecast: a raised bank with no charge absorbs nothing, a bank covers only its arc, responses can change settings mid-window, and enemy fire timing is unknown.";
function shieldRechargeClock(view, module) {
    const delay = view.rules?.shieldCooldown;
    const neverHit = ctx.finite(module.lastHit) && module.lastHit <= -1e9;
    const until = ctx.finite(module.cooldownUntil) ? module.cooldownUntil :
      !neverHit && ctx.finite(module.lastHit) && ctx.finite(delay) ? module.lastHit + delay : null;
    return { remaining: ctx.finite(until) && ctx.finite(view.time) ? Math.max(0, until - view.time) : neverHit ? 0 : null,
      resumesAt: ctx.finite(until) && until > 0 ? until : null, noHitSeconds: ctx.finite(delay) ? delay : null };
  }
function shieldTimeline(view, command = {}) {
    command ??= {};
    const rows = [], label = o => !o ? "commander" : o.kind === "preset" && o.source ? `${o.source}/${o.id}` : `${o.kind}${o.id ? ":" + o.id : ""}`;
    const pct = f => `${Math.round(f * 100)}%`, stable = v => JSON.stringify(v ?? null);
    for (const ship of view.own) {
      const plan = shieldLaserPlan(view, ship, command, { shieldsOnly: true });
      if (!plan?.operationalShields) continue;
      const { start, end, on, raised, pulseOpened, patches, exact } = plan, window = end - start;
      const capacity = view.rules?.shieldCapacity, recharge = view.rules?.shieldRecharge;
      const hullPatch = Object.assign({}, ...patches.map(p => p.systems?.shield));
      // Owner of one effective setting: drafted module/hull edits first, then a module override, then the hull default.
      const ownerOf = (m, field, type = "shield") => {
        if (exact[m.id]?.[field] !== undefined) return "draft (module)";
        const draftHull = type === "shield" ? hullPatch : Object.assign({}, ...patches.map(p => p.systems?.[type]));
        if (draftHull[field] !== undefined) return "draft (hull)";
        if (exact[m.id] !== null && m.mission?.[field] !== undefined && stable(m.mission[field]) !== stable(ship.systems?.[type]?.[field]))
          return `module ${label(m.missionOwners?.[field])}`;
        return `hull ${label(ship.systemOwners?.[type]?.[field] || m.missionOwners?.[field])}`;
      };
      const firstLaser = (ship.inventory || []).find(h => h.type === "laser" && h.hp > 0);
      const program = command.groups?.findLast?.(g => g.shipIds?.includes(ship.id) && g.captain)?.captain || ship.captain?.program;
      const responses = [...(program?.responses || []).map(r => ({ r, orders: r.orders, source: program.entrySources?.responses?.[r.id] || "reflex", when: r.when })),
        ...(program?.watch?.options || []).map(r => ({ r: { ...r, orders: r.change || r.orders }, source: program.entrySources?.options?.[r.id] || "watch-option",
          when: r.precondition || r.chooseWhen || "Decision1 choice" }))];
      const scopes = responses.map(x => ({ ...x, scope: deps.Commands.responseScope(x.r, ship) }));
      const banks = new Map(), depleted = [];
      let anyUp = 0, allUp = 0;
      const segmentsFor = sh => {
        const out = [];
        for (let i = 1; i < plan.times.length; i++) {
          const from = plan.times[i - 1], span = plan.times[i] - from, at = from + span / 2;
          if (!(span > 0)) continue;
          const state = !sh.enabled ? "disabled" : pulseOpened(sh) ? "pulse-gated" : raised(sh, at) ? "raised" : "lowered";
          const last = out.at(-1);
          if (last?.state === state) last.to = plan.times[i] - start; else out.push({ from: from - start, to: plan.times[i] - start, state });
        }
        return out;
      };
      for (let i = 1; i < plan.times.length; i++) {
        const from = plan.times[i - 1], span = plan.times[i] - from, at = from + span / 2;
        if (!(span > 0)) continue;
        const up = plan.shields.filter(sh => raised(sh, at));
        if (up.length) anyUp += span;
        if (up.length === plan.installedShields.length) allUp += span;
      }
      for (const sh of plan.installedShields) {
        const m = ship.inventory.find(h => h.id === sh.id);
        const fields = ["enabled", "strategy", ...(sh.strategy === "cycle" ? ["schedule"] : []), ...(sh.strategy?.startsWith("sync-") ? ["syncSystem"] : []),
          ...(sh.mode === "fixed" ? ["heading", "width"] : [])];
        const owners = {};
        for (const f of fields) (owners[ownerOf(m, f)] ||= []).push(f);
        if (sh.strategy?.startsWith("sync-") && sh.syncSystem === "laser" && firstLaser)
          (owners[`laser ${ownerOf(firstLaser, "schedule", "laser").replace(/^draft \(module\)$/, "draft")}`] ||= []).push("linked laser schedule");
        const owner = Object.entries(owners).map(([o, fs]) => `${o} (${fs.join(",")})`).join("; ");
        const overrides = scopes.filter(x => [...x.scope].some(([key, row]) => key.startsWith("shield.") && (!row.moduleIds.size || row.moduleIds.has(sh.id))))
          .map(x => ({ responseId: x.r.id, source: x.source, when: x.when, sets: [...x.scope].filter(([key]) => key.startsWith("shield."))
            .map(([key, row]) => `${key.slice(7)}=${typeof row.value === "object" ? stable(row.value) : row.value}`).join(", "),
          restore: x.r.revert?.restore === "pre-response" ? "pre-response" : x.r.revert?.orders ? "revert orders" : "none" }));
        const segments = segmentsFor(sh);
        const lowered = segments.filter(g => g.state === "lowered" || g.state === "disabled");
        const facing = sh.mode === "track" ? "tracking" : !ctx.finite(sh.width) || sh.width >= 2 * Math.PI - 1e-6 ? "all-round" :
          ctx.finite(sh.heading) ? `fixed ${sh.heading.toFixed(2)} ±${(sh.width / 2).toFixed(2)} rad` : "fixed (heading unknown)";
        const key = stable([facing, segments.map(g => [g.from, g.to, g.state]), owner, overrides.map(o => o.responseId)]);
        const charge = ctx.finite(m.shieldCharge) && capacity > 0 ? m.shieldCharge / capacity : null;
        const clock = shieldRechargeClock(view, m);
        if (charge !== null && charge < .1) depleted.push({ moduleId: sh.id, charge: Math.round(charge * 1000) / 1000,
          ...(lowered.length < segments.length ? { raisedWhileDepleted: true } : {}),
          recharge: clock,
          ...(recharge > 0 && clock.remaining !== null ? { fullInSeconds: Math.round((capacity - m.shieldCharge) / recharge + clock.remaining),
            recoveryBasis: "No further absorbed hits; response quiet timers do not guarantee full charge." } : {}) });
        if (!banks.has(key)) banks.set(key, { moduleIds: [], facing, strategy: sh.enabled ? sh.strategy || "steady" : "off",
          ...(sh.strategy === "cycle" && sh.schedule ? { schedule: sh.schedule } : {}), owner,
          loweredFraction: lowered.reduce((n, g) => n + g.to - g.from, 0) / window,
          ...(lowered.length ? { firstLoweredAt: lowered[0].from, longestLoweredSeconds: Math.max(...lowered.map(g => g.to - g.from)) } : {}),
          intervals: segments.slice(0, 6), omittedIntervals: Math.max(0, segments.length - 6), charges: [],
          ...(overrides.length ? { overriddenBy: overrides.slice(0, 4) } : {}) });
        const bank = banks.get(key);
        bank.moduleIds.push(sh.id);
        if (charge !== null) bank.charges.push(charge);
      }
      const charges = plan.installedShields.map(sh => ship.inventory.find(h => h.id === sh.id)?.shieldCharge).filter(ctx.finite);
      const aggregate = capacity > 0 && charges.length ? charges.reduce((a, b) => a + b, 0) / (capacity * charges.length) : null;
      const out = [...banks.values()].map((b, i) => {
        const { charges: c, moduleIds, ...rest } = b;
        return { bank: i + 1, modules: moduleIds.length, moduleIds: moduleIds.slice(0, 4), ...(moduleIds.length > 4 ? { omittedModuleIds: moduleIds.length - 4 } : {}),
          ...rest, ...(c.length ? { charge: { min: Math.round(Math.min(...c) * 1000) / 1000, mean: Math.round(c.reduce((a, b) => a + b, 0) / c.length * 1000) / 1000 } } : {}) };
      });
      const lowest = out.filter(b => b.charge).reduce((a, b) => !a || b.charge.min < a.charge.min ? b : a, null);
      const beam = (ship.incomingBeams?.groups || []).filter(g => ctx.finite(g.lastAt)).sort((a, b) => b.lastAt - a.lastAt)[0];
      rows.push({ shipId: ship.id, rollout: { start, end }, banks: out.slice(0, 6), omittedBanks: Math.max(0, out.length - 6),
        exposure: { noBankRaisedFraction: 1 - anyUp / window, notAllRaisedFraction: 1 - allUp / window,
          ...(plan.shields.some(pulseOpened) ? { pulseGated: "sync-open banks also lower for each own pulse (pulse duty of firing time)" } : {}) },
        protectionNow: { aggregateCharge: aggregate === null ? null : Math.round(aggregate * 1000) / 1000,
          ...(lowest ? { lowestBank: lowest.bank, lowestCharge: lowest.charge.min } : {}),
          ...(depleted.length ? { depleted: depleted.slice(0, 6), omittedDepleted: Math.max(0, depleted.length - 6) } : {}),
          ...(beam ? { latestIncoming: { at: beam.lastAt, ...(ctx.finite(beam.bearing) ? { bearing: Math.round(beam.bearing * 100) / 100 } : {}),
            ageSeconds: Math.max(0, view.time - beam.lastAt) } } : {}) },
        summary: `${ship.id}: ${out.length} bank${out.length === 1 ? "" : "s"}; no bank raised ${pct(1 - anyUp / window)} of window; aggregate charge ${
          aggregate === null ? "unknown" : pct(aggregate)}${lowest && out.length > 1 ? `, lowest bank${lowest.bank} ${pct(lowest.charge.min)}` : ""}${
          depleted.length ? `; ${depleted.length} bank module${depleted.length > 1 ? "s" : ""} below 10% charge${depleted.some(d => d.raisedWhileDepleted) ? " (raised but nearly empty: absorbs little)" : ""}` : ""}. Exposure is not survivability.`,
        basis: SHIELD_TIMELINE_BASIS });
    }
    return rows;
  }
function shieldTimelineWarnings(rows) {
    const warnings = [];
    for (const r of rows) {
      const raisedEmpty = (r.protectionNow.depleted || []).filter(d => d.raisedWhileDepleted);
      if (raisedEmpty.length) warnings.push({ code: "SHIELD_BANK_DEPLETED", blocking: false, shipId: r.shipId, path: "systems.shield",
        moduleIds: raisedEmpty.map(d => d.moduleId), aggregateCharge: r.protectionNow.aggregateCharge,
        message: `${r.shipId}: ${raisedEmpty.length} scheduled-raised shield module${raisedEmpty.length > 1 ? "s are" : " is"} below 10% charge${
          r.protectionNow.aggregateCharge !== null ? ` while aggregate charge reads ${Math.round(r.protectionNow.aggregateCharge * 100)}%` : ""}; a raised empty bank absorbs almost nothing until it recharges${
          ctx.finite(raisedEmpty[0].fullInSeconds) ? ` (~${raisedEmpty[0].fullInSeconds} s to full without hits)` : ""}.`,
        recovery: "Inspect shieldTimeline banks: lower exposure until depleted banks recharge, or face charged banks toward the delivered incoming bearing. A prepared response when:'coverage-loss' (coverageBelow) acts at the first own review after delivered fire finds raised facing cover low. This is own state, not a damage forecast." });
    }
    return warnings;
  }
function shieldCoverageWarnings(rows) {
    return rows.filter(r => r.uncoveredFireSeconds > 1e-9).map(r => ({ code: "FIRE_WINDOW_UNSHIELDED", shipId: r.shipId,
      blocking: false, path: "systems.shield", uncoveredFireSeconds: r.uncoveredFireSeconds,
      uncoveredFireWindows: r.uncoveredFireWindows, fireCoveredFraction: r.fireCoveredFraction,
      message: `${Math.round((1 - r.fireCoveredFraction) * 100)}% of scheduled laser fire time (${Math.round(r.uncoveredFireSeconds)} s in ${r.uncoveredFireWindows} window${r.uncoveredFireWindows === 1 ? "" : "s"}) has no own shield raised.`,
      tradeoff: "Open shields let own pulses out but leave hardware exposed during those windows; raised shields protect but can obstruct own fire where arcs intersect.",
      recovery: "If unintended, adjust shield cycle/sync/facing or laser duty and validate again; inspect shieldCoverage for the timeline." }));
  }
function blockerFixAge(diagnostic) {
    const at = diagnostic?.relation?.at, epoch = diagnostic?.relation?.knowledgeEpoch ?? diagnostic?.blocker?.evidenceEpoch;
    return ctx.finite(at) && ctx.finite(epoch) ? Math.max(0, at - epoch) : null;
  }
function rangingSensors(ship) {
    const groups = ship.effectiveSensors || (ship.systems?.sensor ? [ship.systems.sensor] : []);
    return (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0 && !m.payloadId).filter(m => {
      const task = groups.find(g => g.moduleIds?.includes(m.id)) || groups.find(g => !g.moduleIds) || null;
      return task && task.mode !== "off" && task.active !== false && (!task.schedule || task.schedule.duty > 0);
    }).map(m => m.id);
  }
function contactGuidance(ship, patch = null, horizon = 60) {
    const progress = ship.flightProgress;
    const flight = patch?.flight || (["complete", "failed"].includes(progress?.status) ? ctx.active(ship) : ship.flight), out = [];
    const sequence = flight?.mode === "sequence";
    for (const [legIndex, leg] of (sequence ? flight.legs || [] : [flight]).entries()) {
      if (!patch?.flight && sequence && legIndex < (progress?.index || 0)) continue;
      // The generic gate can choose a different contact each evaluation; only its following strike can bind one.
      if (leg?.mode === "coast" && leg.until?.contactId === "any-contact") continue;
      let contactId = leg?.contactId || leg?.until?.contactId || leg?.objective?.contactId;
      const dynamic = leg?.mode === "strike" && (contactId === "gate" || contactId === "nearest-contact");
      if (dynamic) {
        const binding = progress?.targetBinding;
        const startedAt = sequence ? progress?.startedAt : leg.startedAt ?? progress?.startedAt;
        if (patch?.flight || legIndex !== progress?.index || binding?.selector !== contactId ||
            binding.legIndex !== legIndex || !ctx.finite(startedAt) || binding.startedAt !== startedAt) continue;
        contactId = binding.contactId;
      }
      if (contactId) out.push({ shipId: ship.id, contactId, legIndex, ...(dynamic ? { bound: true } : {}),
        horizon: Math.min(600, Math.max(horizon, leg.timeout || leg.horizon || 0)) });
    }
    return out;
  }
function guidanceWarnings(view, command = {}) {
    command ??= {};
    const patchFor = ship => command.groups?.find(g => g.shipIds?.includes(ship.id));
    const horizon = Math.min(600, Math.max(1, command.duration || 60));
    const references = view.own.filter(s => s.alive !== false).flatMap(ship => {
      const patch = patchFor(ship), program = patch?.captain || ship.captain?.program;
      return [...contactGuidance(ship, patch, horizon), ...(program?.responses || []).flatMap(r =>
        contactGuidance({ ...ship, flight: r.orders?.flight || { mode: "coast" }, flightProgress: null }, null, horizon)
          .map(ref => ({ ...ref, responseId: r.id })))];
    });
    if (!references.length) return [];
    const contacts = [...view.contacts, ...view.own.flatMap(s => Object.values(s.receivedIntel?.contacts || {}).map(c =>
      ({ ...c, ownerId: acquisitionPicture(s) })))];
    const localView = { ...view, contacts };
    const origins = c => [c.origin, ...(c.lineage || []), ...(c.lineageOrigins || []),
      { observerId: c.ownerId ?? c.receiverId, trackId: c.id }].filter(o => o?.observerId && o.trackId)
      .map(o => JSON.stringify([o.observerId, o.trackId]));
    const sameEvidence = (a, b) => a && b && (a === b ||
      origins(a).some(key => origins(b).includes(key)));
    const tasks = receiver => {
      const patch = patchFor(receiver), hull = deps.Commands.mergeMission(receiver.systems?.sensor, patch?.systems?.sensor || {});
      const groups = patch?.systems?.sensor?.groups || (!patch?.systems?.sensor ? receiver.effectiveSensors : null) || hull.groups || [];
      return (receiver.inventory || []).filter(m => m.hp > 0 && m.type === "sensor" && !m.payloadId).map(m => {
        const group = groups.find(g => g.moduleIds?.includes(m.id)) || groups.find(g => !g.moduleIds);
        return { moduleId: m.id, mission: group || hull,
          ...(group ? { groupId: group.id } : {}) };
      });
    };
    const assessments = [];
    for (const ref of references) {
      const follower = view.own.find(s => s.id === ref.shipId);
      // A fleet ID may name another receiver's delivered address; lineage then finds each receiver's own copy.
      const target = ref.bound ? ctx.resolveReceiverContact(localView, ref.contactId, follower.id, { localOnly: true }).contact :
        ctx.canonicalContact(localView, ref.contactId, follower.id) ||
        (view.scope === "commander" ? ctx.canonicalContact(localView, ref.contactId) : null);
      if (ref.bound && !target) continue;
      const receivers = view.own.filter(r => r.alive !== false && (r.layer ?? 0) === (follower.layer ?? 0)).map(receiver => {
        const local = ref.bound && receiver === follower ? target : contacts.find(c => ctx.receiverHoldsContact(localView, receiver, c) &&
          (c.layer ?? 0) === (receiver.layer ?? 0) && !c.mergedInto && !c.supersededBy &&
          (c.deliveredAt ?? view.time) <= view.time && (ctx.measurementEpoch(c) ?? view.time) <= view.time &&
          sameEvidence(target, c));
        const sensors = tasks(receiver).map(({ moduleId, mission: s, groupId }) => {
          let reason = !local ? "no-delivered-target" : s.mode === "off" || s.schedule?.duty === 0 ? "off" :
            s.active !== true ? "passive-only" : null;
          let firstFailedSample;
          if (!reason) {
            const cue = s.targetId ? ctx.canonicalContact(localView, s.targetId, receiver.id) :
              s.mode === "auto" ? deps.Targeting.autoTrack(engagementContacts(localView, receiver), receiver.layer ?? 0, view.time) : null;
            const body = view.bodies.find(b => b.id === s.targetId && (receiver.layer ?? 0) === 0);
            const tracked = ["auto", "track"].includes(s.mode) && (cue || body);
            const width = s.mode === "auto" && !s.targetId && tracked ? Math.min(s.width ?? 2 * Math.PI, s.focusWidth || .7) : s.width;
            const dt = view.time - (local.stateEpoch ?? local.epoch ?? view.time);
            const x = local.x + (local.vx || 0) * dt - receiver.x, y = local.y + (local.vy || 0) * dt - receiver.y;
            const vx = (local.vx || 0) - (receiver.vx || 0), vy = (local.vy || 0) - (receiver.vy || 0);
            const closest = Math.max(0, Math.min(ref.horizon, -(x * vx + y * vy) / (vx * vx + vy * vy || 1)));
            const samples = [0, ref.horizon / 4, ref.horizon / 2, ref.horizon * .75, ref.horizon, closest];
            const inside = samples.every(t => {
              if (ctx.finite(width) && width >= 2 * Math.PI) return true;
              const dx = x + vx * t, dy = y + vy * t, bearingOnly = local.kind === "bearing";
              const range = bearingOnly ? null : Math.hypot(dx, dy);
              const bearing = bearingOnly ? local.bearing : Math.atan2(dy, dx);
              let heading = s.heading, undefinedCueDirection = false;
              if (tracked) {
                if (cue?.kind === "bearing") heading = cue.bearing;
                else {
                  const q = cue || body, age = view.time - (q.stateEpoch ?? q.epoch ?? view.time);
                  const qx = q.x + (q.vx || 0) * (age + t) - receiver.x - (receiver.vx || 0) * t;
                  const qy = q.y + (q.vy || 0) * (age + t) - receiver.y - (receiver.vy || 0) * t;
                  heading = Math.atan2(qy, qx);
                  undefinedCueDirection = !ctx.finite(qx) || !ctx.finite(qy) || qx === 0 && qy === 0;
                }
              }
              const age = Math.max(0, view.time - (ctx.measurementEpoch(local) ?? view.time)) + t;
              const sigma = bearingOnly ? 3 * (local.bearingSigma || 0) :
                Math.atan2(3 * ((local.positionSigma || 0) + (local.velocitySigma || 0) * age), range);
              const offset = Math.abs(Math.atan2(Math.sin(bearing - heading), Math.cos(bearing - heading)));
              const half = width / 2 + 1e-9;
              if (ctx.finite(width) && ctx.finite(bearing) && ctx.finite(heading) && offset + sigma <= half) return true;
              const cause = !ctx.finite(width) ? "width-unavailable" :
                undefinedCueDirection || !bearingOnly && (!ctx.finite(range) || range === 0) || !ctx.finite(bearing) ? "bearing-geometry-unavailable" :
                !ctx.finite(heading) ? "heading-unavailable" : !ctx.finite(sigma) ? "uncertainty-unavailable" :
                offset > half ? "pointing-offset" : sigma > half ? "3sigma-uncertainty" : "combined-pointing-and-3sigma";
              firstFailedSample = { cause, secondsFromBoundary: +t.toFixed(3),
                ...(ctx.finite(width) ? { widthRad: +width.toFixed(4) } : {}),
                ...(cause === "pointing-offset" || cause === "3sigma-uncertainty" || cause === "combined-pointing-and-3sigma" ?
                  { requiredWidthRad: +Math.min(2 * Math.PI, 2 * (offset + sigma)).toFixed(4) } : {}) };
              return false;
            });
            if (!inside) reason = "aperture-misses-estimate";
          }
          return { moduleId, ...(groupId ? { groupId } : {}), status: reason || "nominal-refresh", ...(s.targetId ? { cue: s.targetId } : {}),
            ...(firstFailedSample ? { firstFailedSample } : {}),
            ...(local ? { correctivePatch: { mode: "track", targetId: local.id, active: true,
              width: 2 * Math.PI, ...(s.schedule?.duty === 0 ? { schedule: { ...s.schedule, duty: 1 } } : {}) } } : {}) };
        });
        return { shipId: receiver.id, contactId: local?.id ?? null, ...(local ? { kind: local.kind, observedAt: ctx.measurementEpoch(local) } : {}), sensors };
      });
      assessments.push({ ref, receivers });
    }
    const warnings = [];
    for (const { ref, receivers } of assessments) {
      if (receivers.some(r => r.sensors.some(s => s.status === "nominal-refresh"))) continue;
      const editable = receivers.find(r => r.contactId && r.sensors.length);
      const hasMiss = r => r.sensors.some(s => s.firstFailedSample);
      let ranked = -1;
      if (receivers.length > 4) {
        ranked = receivers.findIndex(r => r.shipId === ref.shipId && hasMiss(r));
        if (ranked < 0) ranked = receivers.findIndex(hasMiss);
      }
      const shown = ranked >= 4 ? [receivers[ranked], ...receivers.slice(0, 3)] : receivers.slice(0, 4);
      warnings.push({ code: "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED", blocking: false, shipId: ref.shipId,
        scope: "future-active-aperture-support",
        contactId: ref.contactId, legIndex: ref.legIndex, ...(ref.responseId ? { responseId: ref.responseId } : {}),
        horizonSeconds: ref.horizon, receivers: shown.map(r => {
          if (r.sensors.length <= 4) return r;
          const miss = r.sensors.findIndex(s => s.firstFailedSample && s.cue === r.contactId);
          const ranked = miss < 0 ? r.sensors.findIndex(s => s.firstFailedSample) : miss;
          return { ...r, sensors: ranked >= 4 ? [r.sensors[ranked], ...r.sensors.slice(0, 3)] : r.sensors.slice(0, 4),
            omittedSensors: r.sensors.length - 4 };
        }),
        ...(receivers.length > 4 ? { omittedReceivers: receivers.length - 4 } : {}),
        message: "Future active ranging lacks nominal aperture support over this planned horizon; this does not assess absence of current own, associated or relayed evidence.",
        basis: "Delivered receiver-local evidence only. Samples extrapolate current velocities and 3-sigma growth, not the planned trajectory, new returns or passive fixes. No detection or relay guarantee.",
        recovery: editable ? `Contact-cue ${editable.shipId} sensor ${editable.sensors[0].moduleId}${editable.sensors[0].groupId ? ` in group ${editable.sensors[0].groupId} (preserve other groups)` : ""} with mode:'track', targetId:'${editable.contactId}', active:true and width covering uncertainty; retain its duty/relay support. correctiveEdit uses full-width acquisition; narrow after inspecting covariance.` :
          "Deliver a target address to an operational sensor receiver (inspect contact facet addresses), then cue that receiver's sensor; do not launch on an unsupported aging estimate.",
        ...(editable ? { correctiveEdit: { shipId: editable.shipId,
          field: editable.sensors[0].groupId ? `systems.sensor.groups[id=${editable.sensors[0].groupId}]` : "systems.sensor",
          fields: editable.sensors[0].correctivePatch } } : {}) });
    }
    for (const receiver of view.own) {
      if (receiver.alive === false || !receiver.inventory?.some(m => m.hp > 0)) continue;
      const supported = assessments.filter(a => a.ref.shipId !== receiver.id &&
        a.receivers.some(r => r.shipId === receiver.id && r.contactId));
      if (!supported.length) continue;
      const patch = patchFor(receiver), program = patch?.captain || receiver.captain?.program;
      for (const response of program?.responses || []) {
        const writes = deps.Commands.responseWrites(receiver, response, patch);
        const disabled = writes.filter(w => {
          if (!receiver.inventory.some(m => m.id === w.moduleId && m.hp > 0)) return false;
          if (w.type === "laser") return w.fields.enabled === false || w.fields.schedule?.duty === 0;
          if (w.type !== "sensor") return false;
          const task = tasks(receiver).find(t => t.moduleId === w.moduleId)?.mission;
          return task?.active === true && task.mode !== "off" && task.schedule?.duty !== 0 &&
            (w.fields.active === false || w.fields.mode === "off" || w.fields.schedule?.duty === 0);
        });
        if (!disabled.length) continue;
        warnings.push({ code: "CAPTAIN_GUIDANCE_SUPPORT_DISABLED", blocking: false, shipId: receiver.id, responseId: response.id,
          trigger: response.when, moduleIds: disabled.slice(0, 8).map(w => w.moduleId),
          ...(disabled.length > 8 ? { omittedModuleIds: disabled.length - 8 } : {}),
          followers: supported.slice(0, 4).map(a => ctx.pick(a.ref, ["shipId", "contactId", "legIndex"])),
          message: "This response disables active ranging or lasers on a receiver holding delivered evidence for friendly contact-following guidance.",
          recovery: `Edit ${response.id} to preserve active contact-cued sensor modules and required lasers, or explicitly accept losing this support; inspect officers ${receiver.id} facet:schedules for exact fields and re-arm gates.` });
      }
    }
    return warnings;
  }
const passiveRangeRecovery = view => ("Fresh delivered passive rays from separated probes can fix range when association and geometry permit; ambiguity revokes the fix. " +
      `Inspect contact full for crossFix diagnostics and own ship geometry; ${view.scope === "commander" ?
        "orders flight actions (burn, waypoint or formation)" : "stage_actions flight within delegated authority"} can change the baseline. No fix or fire eligibility is guaranteed.`);
function sensorRecovery(view, ship, contactId = null) {
    const installed = (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0 && !m.payloadId);
    const active = rangingSensors(ship);
    const hardware = !installed.length ? `No installed operational sensor on ${ship.id}.` :
      `Installed sensors on ${ship.id}: ${installed.slice(0, 3).map(m => m.id).join(", ")}${installed.length > 3 ? ` +${installed.length - 3}` : ""}; ` +
        `active ranging ${active.length ? `${active.slice(0, 3).join(", ")}${active.length > 3 ? ` +${active.length - 3}` : ""}` : "off/passive"}.`;
    if (!installed.length) return hardware;
    const groups = ship.systems?.sensor?.groups;
    const fields = contactId ? `mode:'track',targetId:${JSON.stringify(contactId)},active:true` : "active:true";
    const edit = view.scope === "commander" ? "orders" : "stage_actions";
    return `${hardware} Options: inspect({kind:'orders',id:${JSON.stringify(ship.id)},facet:'schedules'}); ` +
      (groups?.length ? `Use the sensor action in ${edit}, with settings.groups using ${fields}; retain complete groups and other fields.` :
        view.scope === "commander" ? `Use orders changes:[{hulls:[${JSON.stringify(ship.id)}],actions:[{action:'sensor',settings:{${fields}}}]}].` :
          `Use stage_actions({changes:[{action:'sensor',settings:{${fields}}}]}) within delegated authority.`) +
      (contactId ? "" : " Choose a fixed heading or a contact cue actually delivered to this receiver.") +
      " Cueing a narrower aperture trades coverage for active reach; return still requires reach and line of sight. Active emission exposes the sensor.";
  }
const receiverTracks = new WeakMap();
const rankFireReasons = reasons => {
    const rank = r => ctx.lineOfFireReasons.has(r) ? 3 : r === "pulse-reach" ? 2 : ctx.trackEvidenceReasons.has(r) ? 0 : 1;
    return [...new Set(reasons || [])].map((r, i) => [r, i]).sort((a, b) => rank(b[0]) - rank(a[0]) || a[1] - b[1]).map(([r]) => r);
  };
function bearingRangeDiagnosis(view, contact, { alliedHardware = true, includeRanging = false } = {}) {
    if (contact?.kind !== "bearing") return null;
    const receiverId = contact.ownerId ?? contact.receiverId ?? null, bearing = contact.bearing ?? contact.angle;
    const sigma = contact.bearingSigma ?? contact.sigma ?? 0, epoch = ctx.measurementEpoch(contact);
    const rx = contact.receiverX ?? contact.originX, ry = contact.receiverY ?? contact.originY;
    if (!receiverTracks.has(view)) {
      const index = new Map();
      for (const c of view.contacts) if (c.kind === "track" && !c.mergedInto && [c.x, c.y].every(ctx.finite) &&
        (ctx.contactAge(view, c) ?? Infinity) <= 30) {
        const key = c.ownerId ?? c.receiverId ?? null;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(c);
      }
      receiverTracks.set(view, index);
    }
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const along = [bearing, rx, ry, epoch].every(ctx.finite) ? (receiverTracks.get(view).get(receiverId) || [])
      .filter(t => (t.layer ?? 0) === (contact.layer ?? 0)).map(t => {
        const dt = epoch - (t.stateEpoch ?? t.epoch ?? epoch);
        const x = t.x + (t.vx || 0) * dt - rx, y = t.y + (t.vy || 0) * dt - ry, range = Math.hypot(x, y);
        if (!(range > 0)) return null;
        const delta = Math.abs(wrap(Math.atan2(y, x) - bearing));
        const gate = 3 * Math.hypot(sigma, ((t.positionSigma || 0) + (t.velocitySigma || 0) * Math.abs(dt)) / range) + .002;
        return delta <= gate ? { contactId: t.id, deltaRad: +delta.toFixed(4), rangeKm: Math.round(range),
          fireEligible: boundaryFireForecast(view, t)?.eligible ?? null } : null;
      }).filter(Boolean).sort((a, b) => a.deltaRad - b.deltaRad || String(a.contactId).localeCompare(String(b.contactId))) : [];
    alliedHardware = alliedHardware && view.scope === "commander";
    const ship = view.own.find(s => s.id === receiverId);
    const relays = alliedHardware ? view.own.filter(s => s.id !== receiverId && s.alive !== false && (s.layer ?? 0) === (contact.layer ?? 0) &&
      s.inventory?.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId)).map(s => s.id) : [];
    const at = ctx.finite(epoch) ? ` at t=${+epoch.toFixed(2)}` : "", line = ctx.finite(bearing) ? ` ${bearing.toFixed(3)} rad` : "";
    const first = along[0];
    const summary = `${contact.id} is bearing-only: no range on a bearing-only track (passive bearing${line} from ${contact.sourceId ?? receiverId ?? "?"}${at}).` +
      (first ? ` It lies along ranged track ${first.contactId} (Δ${first.deltaRad} rad, ~${first.rangeKm} km${first.fireEligible === true ?
        ", fire-eligible now" : first.fireEligible === false ? ", not fire-eligible now" : ""}): one emitter may appear as both, or a separate object may share that line.` : "");
    const recoveries = [
      ...(first ? [`Fire control already evaluates ${first.contactId}; this bearing will not gain range by itself because active returns from that direction associate to ${first.contactId}.`] : []),
      ship ? sensorRecovery(view, ship, contact.id) : "Receiver hardware is unavailable; inspect the own receiver before editing.",
      !alliedHardware ? "Allied ranging hardware is outside this hull's information; an allied ranged track actually delivered to this hull is evaluated like an own track." :
      relays.length ? `Allied operational sensors on this layer: ${relays.slice(0, 3).join(", ")}${relays.length > 3 ? ` +${relays.length - 3}` : ""}. ` +
        "Inspect each hull's schedules and contact addresses, then use an orders sensor action with active:true and its own delivered cue or a fixed heading. A qualifying relay must reach this hull." :
        "No allied operational sensor on this layer.",
      "Closing range strengthens active returns.",
      passiveRangeRecovery(view),
      `A powered warhead hull can accept a known bearing/home-on-jam contact ID as standing strike intent: use {action:'strike',contactId} in ${view.scope === "commander" ?
        "orders" : "stage_actions within delegated authority"}. ` +
        "This is not bearing-only homing: it coasts until fresh receiver-delivered range arrives, within its timeout; terminal arming also needs range.",
    ];
    return { reason: "bearing-only-no-range", contactId: contact.id, receiverId, ...(ctx.finite(bearing) ? { bearing: +bearing.toFixed(4) } : {}),
      epoch: epoch ?? null, alongRangedTracks: along.slice(0, 3), ...(along.length > 3 ? { omittedAlong: along.length - 3 } : {}),
      summary, recoveries,
      recoveryCodes: [...(first ? ["ranged-association"] : []), ship ? "own-sensor-tasking" : "inspect-receiver",
        !alliedHardware ? "delivered-allied-only" : relays.length ? "allied-ranging" : "no-allied-ranging",
        "close-range", "passive-limits", "standing-strike-awaits-range"],
      ...(includeRanging && ship ? { ranging: rangingDiagnosis(view, ship, contact) } : {}) };
  }
const boundaryFireForecast = (view, contact, ship = null) =>
    (!ship || (contact?.ownerId ?? contact?.receiverId ?? (view.scope === "receiver" ? ship.id : null)) === ship.id) &&
      contact?.fireControl?.evaluatedAt === view.time ? contact.fireControl : null;
function receiverFireTargets(view, ship, standing = [], { requireStanding = false } = {}) {
    const explicit = standing.filter(s => s.enabled !== false && s.mode === "track")
      .flatMap(s => s.targetIds || [s.targetId]).filter(Boolean)
      .map(id => ctx.canonicalContact(view, id, ship.id)?.id ?? id);
    const automatic = standing.some(s => s.enabled !== false && s.mode !== "track");
    return view.contacts.filter(c => ctx.receiverHoldsContact(view, ship, c) &&
      !c.mergedInto && !c.supersededBy && (c.layer ?? 0) === (ship.layer ?? 0) &&
      ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time && ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time &&
      (automatic || !explicit.length || explicit.some(id => ctx.matchesContact(c, id))))
      .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a))
      .map(c => {
        const forecast = boundaryFireForecast(view, c, ship);
        return { ...c, fireControl: forecast?.standing?.evaluatedAt === view.time ? forecast.standing : requireStanding ? null : forecast };
      });
  }
function fireEvidence(view, ship, contact) {
    if (!contact) return { source: "none", age: null, observedAt: null, deliveredAt: null };
    const originId = contact.estimateReceiverId ?? contact.originReceiverId ?? contact.measurement?.originReceiverId ??
      contact._measurement?.originReceiverId ?? contact.origin?.observerId ?? contact.sensorSourceId ?? contact.sourceId ??
      contact.ownerId ?? contact.receiverId;
    return { source: ((contact.ownerId ?? contact.receiverId) === ship.id && contact.fireControl?.source) ||
      (originId ? originId === ship.id ? "own" : "relayed" : "unknown"),
      originId: originId ?? null, age: ctx.contactAge(view, contact), observedAt: ctx.measurementEpoch(contact) ?? null,
      deliveredAt: contact.deliveredAt ?? null };
  }
function fireGateView(view, ship, command = {}, assessed = null) {
    const rows = [];
    for (const intent of ctx.laserIntents(ship, command).filter(i => i.mode === "track"))
      for (const [index, requestedId] of (intent.targetIds || [intent.targetId]).filter(Boolean).entries()) {
        const contact = ctx.canonicalContact(view, requestedId, ship.id);
        const diagnostic = assessed?.find(r => r.requestedId === requestedId &&
          r.moduleIds.some(id => intent.moduleIds.includes(id)));
        const forecast = diagnostic?.forecast || boundaryFireForecast(view, contact, ship);
        const battery = forecast?.batteries?.find(b => b.moduleIds.some(id => intent.moduleIds.includes(id)));
        const evidence = fireEvidence(view, ship, contact), cap = intent.firePolicy === "eliminate" ?
          intent.maxEvidenceAge ?? null : Math.min(intent.maxEvidenceAge ?? Infinity, 8);
        const probability = battery?.standardProbability || forecast?.standardProbability;
        const current = engagementForecast(view, ship, intent, contact && { ...contact, fireControl: forecast });
        rows.push({ priority: index + 1, requestedId, localId: contact?.id ?? null,
          alias: contact ? engagementLineage(view, ship, requestedId, contact).via : "unresolved",
          moduleIds: intent.moduleIds.slice(0, 4), omittedModules: Math.max(0, intent.moduleIds.length - 4),
          evidence: { ...evidence, orderAgeStopSeconds: intent.maxEvidenceAge ?? null, effectiveAgeStopSeconds: cap,
            ageGate: !ctx.finite(evidence.age) ? "unknown" : cap !== null && evidence.age > cap ? "blocked" : "passed" },
          standardProbability: probability || { result: forecast?.reasons?.includes("hit-probability-floor") ? "blocked" : "unknown",
            value: forecast?.estimatedHitProbability ?? null, threshold: view.rules.combat?.hitThreshold ?? null,
            ...forecast?.probabilitySummary, basis: forecast?.probabilitySummary?.basis ?? "unknown" },
          reach: battery?.reach || forecast?.reach || { result: "unknown", limitKm: view.rules.engagementRange ?? 2000 },
          lane: { result: current.reasons.some(r => ["target-occluded", "friendly-beam-obstruction"].includes(r)) ? "blocked" :
            battery?.laneClearance ?? forecast?.laneClearance ?? "unknown", ...(current.blocker ? { blocker: current.blocker } : {}) },
          status: current.status, reasons: current.reasons,
          settings: diagnostic ? "proposed-boundary" : "standing-boundary" });
      }
    const unlisted = unlistedFireTargets(view, ship, command, rows, assessed);
    return rows.length ? { shipId: ship.id, at: view.time, rows: rows.slice(0, 8), omittedTargets: Math.max(0, rows.length - 8),
      ...(unlisted ? { unlisted } : {}),
      basis: "Conditional per-designated-target gates, not priority allocation, a shot or survival. Original observation age, never extrapolated pose age. Unknown gates were not evaluated.",
      inspect: { kind: "ship", id: ship.id, facet: "acquisition" } } : null;
  }
function unlistedFireTargets(view, ship, command, rows, assessed) {
    const intents = ctx.laserIntents(ship, command).filter(i => i.mode === "track" && i.enabled !== false);
    if (!intents.length || !rows.length) return null;
    const listed = new Set(rows.map(r => r.localId).filter(Boolean)), found = [];
    for (const c of engagementContacts(view, ship)) {
      if (c.kind !== "track" || listed.has(c.id) || (c.layer ?? 0) !== (ship.layer ?? 0)) continue;
      const forecast = assessed?.find(r => r.unlisted && r.contactId === c.id)?.forecast || boundaryFireForecast(view, c, ship);
      const fit = intents.filter(i => engagementForecast(view, ship, i, { ...c, fireControl: forecast }).status === "eligible");
      if (!fit.length) continue;
      const age = ctx.contactAge(view, c);
      found.push({ localId: c.id, ageSeconds: ctx.r1(age), sigmaKm: ctx.r1((c.positionSigma || 0) + (c.velocitySigma || 0) * (age || 0)),
        probability: ctx.finite(forecast?.estimatedHitProbability) ? Math.round(forecast.estimatedHitProbability * 100) / 100 : null,
        status: "eligible", moduleIds: fit.flatMap(i => i.moduleIds).slice(0, 4) });
    }
    if (!found.length) return null;
    found.sort((a, b) => (b.probability ?? -1) - (a.probability ?? -1) || a.ageSeconds - b.ageSeconds || a.localId.localeCompare(b.localId));
    const listedEligible = rows.filter(r => r.status === "eligible").length, add = found.map(r => r.localId);
    const extend = i => [...new Set([...(i.targetIds || [i.targetId]).filter(Boolean), ...add])].slice(0, 64);
    const patch = intents.length === 1 ? { systems: { laser: { mode: "track", targetIds: extend(intents[0]) } } } :
      { moduleMissions: Object.fromEntries(intents.flatMap(i => i.moduleIds.map(id => [id, { mode: "track", targetIds: extend(i) }]))) };
    return { listedEligible, listedTotal: rows.length, eligible: found.slice(0, 4), omitted: Math.max(0, found.length - 4),
      ...(listedEligible ? {} : { allListedIneligible: true,
        listedStatus: rows.slice(0, 4).map(r => ({ id: r.requestedId, status: r.status, reason: r.reasons[0] ?? null, ageSeconds: ctx.r1(r.evidence.age) })) }),
      correctiveCall: { tool: "draft_edit", arguments: { ...(view.source?.side ? { snapshotId: ctx.snapshot(view) } : {}), shipId: ship.id, patch } },
      autoAlternative: { systems: { laser: { mode: "auto", targetId: null, targetIds: null } } } };
  }
function engagementContacts(view, ship) {
    return view.contacts.filter(c => !c.mergedInto && !c.supersededBy &&
      ctx.receiverHoldsContact(view, ship, c) &&
      ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time &&
      ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time);
  }
function engagementForecast(view, ship, intent, contact) {
    const forecast = boundaryFireForecast(view, contact, ship);
    const batteries = forecast?.batteries?.filter(b => b.moduleIds.some(id => intent.moduleIds.includes(id)));
    const chosen = batteries?.find(b => b.eligible) || batteries?.[0];
    let status = "unavailable", reasons = [], scope = chosen ? "battery-conditional-designation" : "hull-conditional-designation";
    if (forecast) {
      status = (chosen || forecast).eligible ? "eligible" : "blocked";
      reasons = status === "eligible" ? [] : (chosen || forecast).reasons || [];
    }
    const age = contact ? ctx.contactAge(view, contact) : null;
    if (intent.enabled === false) { status = "disabled"; reasons = ["laser-disabled"]; }
    else if (!contact) { status = "unresolved"; reasons = ["designated-track-not-delivered"]; scope = "receiver-evidence"; }
    else if ((contact.layer ?? 0) !== (ship.layer ?? 0)) { status = "blocked"; reasons = ["target-layer"]; }
    else if (age !== null && intent.maxEvidenceAge != null && age > intent.maxEvidenceAge) {
      status = "stale"; reasons = ["max-evidence-age"]; scope = "receiver-evidence";
    } else if (intent.firePolicy !== "eliminate" && contact.kind === "track" && age > 8) {
      status = "stale"; reasons = ["stale-track"]; scope = "receiver-evidence";
    }
    if (status === "eligible" && intent.mode === "fixed") {
      const dt = view.time - contact.epoch, heading = Math.atan2(contact.y + (contact.vy || 0) * dt - ship.y,
        contact.x + (contact.vx || 0) * dt - ship.x);
      if (Math.abs(Math.atan2(Math.sin(heading - intent.heading), Math.cos(heading - intent.heading))) > intent.width / 2) {
        status = "blocked"; reasons = ["pointing-arc"]; scope = "receiver-evidence";
      }
    }
    if (status === "blocked") status = reasons.some(r => ["stale-track", "max-evidence-age"].includes(r)) ? "stale" :
      reasons.includes("pulse-reach") ? "out-of-range" : reasons.includes("target-occluded") || reasons.includes("friendly-beam-obstruction") ? "occluded" : "blocked";
    const blocker = reasons.some(r => ["friendly-beam-obstruction", "target-occluded"].includes(r)) ?
      chosen?.friendlyObstruction?.blocker || chosen?.blocker || forecast?.blocker : null;
    const relation = chosen?.friendlyObstruction?.relation;
    const ownBlocker = blocker && ["friendly-navigation", "friendly-hull"].includes(blocker.kind);
    const geometry = ownBlocker ? relation ? {
      blockerId: blocker.id, ...ctx.pick(relation, ["clearanceKm", "requiredClearanceKm", "suggestedSeparationKm", "knowledgeEpoch"]),
      lateralNeededKm: ctx.finite(relation.suggestedSeparationKm) ? relation.suggestedSeparationKm :
        ctx.finite(relation.requiredClearanceKm) && ctx.finite(relation.clearanceKm) ?
          Math.ceil(Math.max(0, relation.requiredClearanceKm - relation.clearanceKm + .01) * 100) / 100 : null,
    } : friendlyOccluder(view, ship, blocker, contact?.id) : null;
    return { at: view.time, status, scope, reasons,
      ...(blocker ? { blocker: ctx.pick(blocker, ["kind", "id", "evidenceEpoch"]) } : {}),
      ...(geometry ? { friendly: geometry } : {}),
      ...(chosen?.engagedContactId ? { engagedLocalId: chosen.engagedContactId } : {}),
      ...(chosen?.engagement ? { engagement: chosen.engagement } : {}),
      ...(ctx.finite(chosen?.cadenceReadyAt ?? forecast?.cadenceReadyAt) ? { cadenceReadyAt: chosen?.cadenceReadyAt ?? forecast.cadenceReadyAt } : {}),
      ...((chosen?.reach || forecast?.reach) ? { reach: chosen?.reach || forecast.reach } : {}) };
  }
function engagementRecovery(view, ship, intent, contact, current, alternatives) {
    if (current.status === "eligible") return { action: "keep-intent", note: "Conditional solution, not a shot or hit." };
    if (current.status === "disabled") return { action: "enable-laser", fields: { enabled: true } };
    if (current.friendly) return { action: "separate-laterally", blockerId: current.friendly.blockerId,
      lateralKm: current.friendly.lateralNeededKm ?? null, then: "preview_draft; clearance is a forecast, not a safe route" };
    if (current.blocker?.kind === "public-body") return { action: "clear-line-of-sight", bodyId: current.blocker.id,
      then: "inspect ship fire-control-detail recoveryForecast; preview_draft before moving" };
    if (current.blocker?.kind === "delivered-contact") return { action: "clear-line-of-sight", localBlockerId: current.blocker.id,
      then: "Change geometry or choose a clear priority alternative; an ambiguous interposer does not authorize fire." };
    if (current.reasons.includes("own-active-shield")) return { action: "coordinate-own-shield",
      fields: { strategy: "sync-open", syncSystem: "laser" }, then: "Review lost protection and preview_draft." };
    if (current.reasons.includes("pointing-arc")) return { action: "repoint-or-widen-laser",
      localId: contact?.id ?? null, then: "Edit laser heading/width for the delivered bearing; preview_draft." };
    if (current.reasons.includes("schedule-closed")) return { action: "open-laser-window",
      fields: { schedule: { period: 1, duty: 1, phase: 0 } } };
    if (current.reasons.includes("cadence")) return { action: "wait-for-cadence", readyAt: current.cadenceReadyAt ?? null };
    const sensors = (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0 && !m.payloadId).map(m => m.id);
    const bearing = contact?.kind === "bearing" ? contact.bearing ?? contact.angle : null;
    return { action: current.status === "out-of-range" ? "close-range-or-retarget" :
      contact ? "refresh-ranging-or-retarget" : "resolve-on-receiver",
      ...(contact ? { cue: { contactId: contact.id, sensorModuleIds: sensors.slice(0, 4),
        fields: { mode: "track", targetId: contact.id, active: true }, ...(ctx.finite(bearing) ? { bearing } : {}) } } : {}),
      ...(alternatives.length ? { alternatives: alternatives.slice(0, 3).map(c => c.id),
        fallback: intent.mode === "track" ? { action: "switch-to-auto", requiresPlayerEdit: true,
          fields: { mode: "auto", firePolicy: "standard", targetId: null, targetIds: null },
          alternative: "Append a delivered candidate to targetIds to retain explicit priorities." } :
          { action: "inspect-alternative", note: "Conditional candidates, not a shot guarantee." } } :
        { then: !contact ? "Inspect contact facet addresses for this receiver's delivered IDs; keep intent while awaiting a ranged relay." :
          sensors.length ? "Cue an own active sensor with mode:track,targetId:LOCAL_ID; close range or await a delivered relay." :
          "Await an allied ranged relay actually delivered to this hull, or enable own active ranging if installed." }) };
  }
function engagementLineage(view, ship, requestedId, contact) {
    const resolved = ctx.resolveReceiverContact(view, requestedId, ship.id);
    const store = ship.receivedIntel || (view.scope === "receiver" ? view.source.intelligence : {}) || {};
    const ref = deps.Targeting.parseReference(requestedId);
    let local = ref?.memberId === ship.id || ref?.scope === "local" ? ref.localId : resolved.lastLocalId;
    const edges = [], seen = new Set();
    while (local && !seen.has(local)) {
      seen.add(local);
      const retired = store.retiredContacts?.[local], next = store.contactAliases?.[local] || retired?.supersededBy || retired?.mergedInto;
      if (ctx.finite(retired?.retiredAt) && retired.retiredAt > view.time) break;
      if (!next) break;
      edges.push({ from: local, into: next, at: ctx.finite(retired?.retiredAt) && retired.retiredAt <= view.time ? retired.retiredAt : null });
      local = next;
    }
    if (!edges.length && contact && local !== contact.id &&
        [...(contact.aliases || []), ...(contact.mergedFrom || [])].includes(local))
      edges.push({ from: local, into: contact.id, at: null });
    return { via: resolved.via, status: resolved.contact && resolved.contact.id === contact?.id ? "resolved" : "unresolved",
      requestedId, localId: resolved.contact?.id ?? null,
      ...(resolved.ambiguous ? deps.Targeting.referenceDetails(resolved) : {}),
      ...(edges.length ? { history: edges.slice(0, 3), omittedHistory: Math.max(0, edges.length - 3) } : {}) };
  }
function engagementMatrix(view, ship) {
    const contacts = engagementContacts(view, ship), standing = ctx.laserIntents(ship);
    const report = ship.fireControl || view.source.turnReport?.ships?.[ship.id]?.fireControl;
    const designations = new Map();
    if (view.scope === "commander") for (const group of ctx.fleetPicture(view).rows)
      for (const c of group.members) if (ctx.receiverHoldsContact(view, ship, c)) designations.set(c.id, group.id);
    const resolved = new Map(), resolve = id => {
      if (!resolved.has(id)) resolved.set(id, ctx.canonicalContact(view, id, ship.id));
      return resolved.get(id);
    };
    const histories = new Map();
    for (const t of report?.targets || []) {
      const id = resolve(t.contactId)?.id ?? t.contactId;
      if (!histories.has(id)) histories.set(id, []);
      histories.get(id).push(t);
    }
    const rows = [], batteries = standing.flatMap(intent => {
      const groups = new Map();
      for (const id of intent.moduleIds) {
        const key = contacts.map(c => boundaryFireForecast(view, c, ship)?.batteries?.findIndex(b => b.moduleIds.includes(id)) ?? -1).join(",");
        if (!groups.has(key)) groups.set(key, { ...intent, moduleIds: [] });
        groups.get(key).moduleIds.push(id);
      }
      return [...groups.values()];
    });
    for (const intent of batteries) {
      const alternatives = contacts.filter(c => engagementForecast(view, ship, intent, c).status === "eligible");
      const eligibleIds = new Set(alternatives.map(c => c.id));
      const requested = intent.mode === "track" ? (intent.targetIds || [intent.targetId]).filter(Boolean) :
        [...contacts].sort((a, b) => Number(eligibleIds.has(b.id)) - Number(eligibleIds.has(a.id)) ||
          Number(b.kind === "track") - Number(a.kind === "track") || (ctx.contactAge(view, a) ?? Infinity) - (ctx.contactAge(view, b) ?? Infinity)).map(c => c.id);
      const first = new Map();
      for (const [index, requestedId] of (requested.length ? requested : [null]).entries()) {
        const c = requestedId ? resolve(requestedId) : null;
        const current = engagementForecast(view, ship, intent, c), evidence = fireEvidence(view, ship, c);
        const previous = c && first.get(c.id);
        if (c && previous === undefined) first.set(c.id, index + 1);
        const history = histories.get(c?.id) || [];
        const rejections = {};
        for (const t of history) for (const [reason, n] of Object.entries(t.withheld || {})) rejections[reason] = (rejections[reason] || 0) + n;
        const dominant = Object.entries(rejections).sort((a, b) => b[1] - a[1])[0];
        const lastAt = Math.max(...history.map(t => t.at ?? -Infinity));
        const moduleCounts = intent.moduleIds.map(id => report?.modules?.[id]?.pulsesEmitted ?? (report?.modules || report?.pulsesEmitted === 0 ? 0 : null));
        const covered = report?.moduleTargetCoverage === "module-target-counters-v1";
        const emissionsCovered = covered || report?.moduleTargetCoverage === "module-target-emissions-v1";
        const moduleTargets = history.flatMap(t => intent.moduleIds.map(id => t.modules?.[id]).filter(Boolean));
        const moduleRejects = {};
        for (const t of moduleTargets) for (const [reason, count] of Object.entries(t.withheld || {}))
          moduleRejects[reason] = (moduleRejects[reason] || 0) + count;
        rows.push({ batteryId: intent.moduleIds[0], moduleIds: intent.moduleIds.slice(0, 8), omittedModules: Math.max(0, intent.moduleIds.length - 8),
          intent: { ...ctx.pick(intent, ["enabled", "mode", "priority", "firePolicy", "maxEvidenceAge"]),
            ...(intent.mode === "track" ? { priorityIndex: index + 1, requestedId } : {}) },
          resolution: { localId: c?.id ?? null, fleetId: c ? designations.get(c.id) ?? null : null,
            ...engagementLineage(view, ship, requestedId, c), ...(previous !== undefined ? { sameTrackAsPriority: previous } : {}) },
          evidence: { ...evidence, kind: c?.kind ?? null, standardMaxAge: 8, maxEvidenceAge: intent.maxEvidenceAge ?? null,
            fireControlMaxAge: intent.firePolicy === "eliminate" ? intent.maxEvidenceAge ?? null : Math.min(intent.maxEvidenceAge ?? Infinity, 8),
            rangedFresh: c?.kind === "track" && ctx.finite(evidence.age) ? evidence.age <= Math.min(intent.maxEvidenceAge ?? Infinity,
              intent.firePolicy === "eliminate" ? Infinity : 8) : false },
          current: { ...current, firstGate: current.reasons?.[0] ?? (current.status === "eligible" ? null : current.status) },
          history: { hullTargetPulses: history.length ? history.reduce((n, t) => n + (t.pulsesEmitted || 0), 0) : null,
            moduleEmissions: moduleCounts.every(ctx.finite) ? moduleCounts.reduce((n, count) => n + count, 0) : null,
            ...(dominant ? { rejection: { reason: dominant[0], evaluations: dominant[1],
              lastEvaluatedAt: ctx.finite(lastAt) ? lastAt : null } } : {}) },
          allocation: { coverage: emissionsCovered ? report.moduleTargetCoverage : "unknown",
            moduleEmissions: emissionsCovered && history.length ? moduleTargets.reduce((n, t) => n + t.pulsesEmitted, 0) : null,
            eligibleEvaluations: covered && history.length ? moduleTargets.reduce((n, t) => n + t.eligible, 0) : null,
            coneRejectedEvaluations: covered && history.length ? moduleRejects["pointing-arc"] || 0 : null,
            omittedHullEvaluations: report?.omittedEvaluations ?? null },
          recovery: engagementRecovery(view, ship, intent, c, current, alternatives.filter(q => q.id !== c?.id)),
          ...(c ? { details: { kind: "contact", id: c.id, facet: "lineage" } } : {}) });
      }
    }
    const shieldOwners = (ship.inventory || []).filter(m => m.hp > 0 && m.type === "shield").map(m => ({
      moduleId: m.id, strategy: deps.Commands.moduleSettings(ship, m).strategy ?? null,
      owner: deps.Commands.moduleOwner(ship, m, "strategy", null, view.time) }));
    const batterySummary = standing.map(intent => {
      const cells = rows.filter(r => r.batteryId === intent.moduleIds[0]);
      return { batteryId: intent.moduleIds[0], moduleIds: intent.moduleIds.slice(0, 8),
        omittedModules: Math.max(0, intent.moduleIds.length - 8), mode: intent.mode, priority: intent.priority,
        primary: intent.mode === "track" ? intent.targetIds?.[0] ?? intent.targetId ?? null : "conditional-auto-selection",
        targets: cells.slice(0, 3).map(r => ({ requestedId: r.intent.requestedId ?? null, localId: r.resolution.localId,
          priorityIndex: r.intent.priorityIndex ?? null, current: r.current.status, reasons: r.current.reasons,
          lastWindow: r.allocation })),
        omittedTargets: Math.max(0, cells.length - 3), shieldOwners: shieldOwners.slice(0, 4),
        omittedShieldOwners: Math.max(0, shieldOwners.length - 4) };
    });
    return { ownFire: ownFire(view, ship), shipId: ship.id, at: view.time, status: standing.length ? "operational-lasers" : "no-live-lasers",
      laserModules: standing.reduce((n, i) => n + i.moduleIds.length, 0), batteryGroups: batteries.length,
      hullPulses: report?.pulsesEmitted ?? null,
      window: [report?.startTime ?? null, report?.endTime ?? null], rows, batteries: batterySummary,
      allocationBasis: "Per-module target emissions/evaluations, not coherent hull pulses or hits. Current eligibility is not allocation. Missing module-target coverage remains unknown; hull-target totals cannot identify a battery.",
      meaning: "Current = conditional delivered-evidence designation forecast, not a shot; hull-scoped forecasts cannot distinguish batteries. History = last window, never a current veto. Module emissions count each participating module; hullTargetPulses count coherent hull pulses. Both repeat across candidate rows: do not sum rows. Fleet reports/aliases are hypotheses, not hull counts.",
      fallback: "Explicit intent permits its priority list and non-allied interposers only; auto requires a player edit.",
      outcome: "Own emissions only; no enemy hit, shield-absorption or kill receipts. Delivered effect evidence: inspect ship fire-control spent.",
      details: { kind: "ship", id: ship.id, facet: "fire-control" } };
  }
function engagementSummary(view) {
    const rows = view.own.filter(s => s.alive !== false).flatMap(ship => {
      const intents = ctx.laserIntents(ship).filter(i => i.enabled !== false);
      if (!intents.length) return [];
      const contacts = engagementContacts(view, ship);
      if (!contacts.length && intents.every(i => i.mode !== "track")) return [];
      const cells = intents.flatMap(intent => {
        const targets = intent.mode === "track" ? (intent.targetIds || [intent.targetId]).filter(Boolean)
          .map(id => ctx.canonicalContact(view, id, ship.id)) : contacts;
        return (targets.length ? targets : [null]).map(c => ({ ...engagementForecast(view, ship, intent, c),
          contactId: c?.id ?? null, ranged: c?.kind === "track", evidenceAge: c ? ctx.contactAge(view, c) : null }));
      });
      if (cells.some(c => c.status === "eligible") || cells.every(c => c.status === "unavailable")) return [];
      const assessed = cells.filter(c => c.status !== "unavailable"), ranged = assessed.filter(c => c.ranged);
      const candidates = ranged.length ? ranged : assessed;
      const best = candidates.find(c => c.status === "occluded") || candidates.find(c => c.status === "out-of-range") ||
        candidates.sort((a, b) => (a.evidenceAge ?? Infinity) - (b.evidenceAge ?? Infinity))[0];
      const unknown = cells.filter(c => c.status === "unavailable").length;
      return [{ shipId: ship.id, status: best.status, reason: best.reasons[0] ?? null, contactId: best.contactId,
        basis: "Same current conditional gate as this local contact's detail; other candidates can have different gates.",
        ...(unknown ? { unassessedCandidates: unknown } : {}) }];
    });
    return rows.length ? { at: view.time, impairedHulls: rows.length, rows: rows.slice(0, 3), omitted: Math.max(0, rows.length - 3),
      inspect: { kind: "ship", facet: "engagement" } } : null;
  }
function evidenceFireControl(view, { id, receiverId } = {}) {
    const picture = view.scope === "commander" ? ctx.fleetPicture(view).rows : engagementContacts(view, view.own[0])
      .map(c => ({ id: null, members: [c], status: ctx.contactState(view, c), association: "receiver-local" }));
    const requested = view.own.flatMap(s => [...ctx.laserIntents(s).flatMap(i => i.targetIds || [i.targetId]), ctx.active(s).contactId]).filter(Boolean);
    const resolved = id ? view.own.filter(s => !receiverId || s.id === receiverId)
      .map(s => ctx.canonicalContact(view, id, s.id)).filter(Boolean) : [];
    const selected = picture.filter(g => id ? g.id === id || g.members.some(c => ctx.matchesContact(c, id) ||
      resolved.some(r => r.id === c.id && (r.ownerId ?? r.receiverId) === (c.ownerId ?? c.receiverId))) :
      ["current", "aging"].includes(g.status) || requested.some(target => target === g.id || g.members.some(c => ctx.matchesContact(c, target))));
    if (id && !selected.length) throw ctx.error("id", "Choose a delivered contact or fleet alias.", picture.map(g => g.id).filter(Boolean));
    const ships = receiverId ? view.own.filter(s => s.id === receiverId) : view.own.filter(s => s.alive !== false);
    if (receiverId && !ships.length) throw ctx.error("shipId", "Choose an own receiver.", view.own.map(s => s.id));
    const rows = [];
    for (const group of selected) for (const ship of ships) {
      const candidates = group.members.filter(c => ctx.receiverHoldsContact(view, ship, c, true) &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time && ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time);
      const intents = ctx.laserIntents(ship), payloads = (ship.inventory || []).filter(m => m.type === "warhead" && m.hp > 0 && !m.payloadId);
      if (!candidates.length && !intents.length && !payloads.length) continue;
      for (const c of candidates.length ? candidates : [null]) {
        const direction = c && contactDirection(view, ship, c), apertures = sensorApertures(view, ship);
        const sigmaKnown = c && (c.kind === "bearing" ? ctx.finite(c.bearingSigma ?? c.sigma) :
          ctx.finite(c.positionSigma) && ctx.finite(c.velocitySigma));
        const overlap = apertureCoverage(apertures, sigmaKnown ? direction : null), evidence = fireEvidence(view, ship, c);
        const aliases = c ? [...new Set([...(c.aliases || []), ...(c.mergedFrom || []),
          ...(c.lineage || []), ...(c.lineageOrigins || [])].map(a => typeof a === "string" ? a : a?.trackId).filter(Boolean))] : [];
        const covariance = c && ctx.pick(c, ["covariance", "positionCovariance", "velocityCovariance"]);
        // Exact matrices remain behind full inspection; inline only small numeric matrices.
        const boundedCovariance = covariance && ctx.bytes(covariance) <= 512 ? covariance : null;
        const base = { fleetId: group.id, receiverId: ship.id, localId: c?.id ?? null,
          ...(id ? { addressResolution: engagementLineage(view, ship, id, c) } : {}),
          association: group.association, aliases: aliases.slice(0, 6), omittedAliases: Math.max(0, aliases.length - 6),
          evidence: { ...evidence, deliveryAgeSeconds: ctx.finite(c?.deliveredAt) ? view.time - c.deliveredAt : null,
            kind: c?.kind ?? null, stateEpoch: c?.stateEpoch ?? c?.epoch ?? null,
            range: !c || c.kind === "bearing" ? "unknown" : ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) < view.time ?
              "constant-velocity-extrapolated" : "observed-at-boundary",
            rangeKm: direction?.rangeKm ?? null, sigmaKm: sigmaKnown ? direction?.sigmaKm ?? null : null,
            observedPositionSigmaKm: c?.positionSigma ?? null, velocitySigmaKmS: c?.velocitySigma ?? null,
            sigmaBasis: "positionSigma + original-observation-age × velocitySigma; conservative aperture envelope",
            ...(covariance && Object.keys(covariance).length && !boundedCovariance ? { covarianceOmitted: true } : {}),
            ...(boundedCovariance && Object.keys(boundedCovariance).length ? { covariance: boundedCovariance } : {}) },
          aperture: { active: overlap.active, covering: overlap.covering.slice(0, 4),
            omittedCovering: Math.max(0, overlap.covering.length - 4), best: overlap.best ?? null,
            uncertaintyAvailable: !!sigmaKnown, sigmaRad3: sigmaKnown ? direction?.sigma ?? null : null },
          details: { kind: "contact", id: c?.id ?? group.id, ...(c ? { shipId: ship.id } : {}), facet: "full" } };
        const forecast = boundaryFireForecast(view, c, ship);
        const actual = forecast?.standing?.evaluatedAt === view.time ? forecast.standing : null;
        for (const intent of intents) {
          const groups = new Map();
          for (const moduleId of intent.moduleIds) {
            const gate = actual?.batteries?.find(b => b.moduleIds.includes(moduleId));
            if (!groups.has(gate)) groups.set(gate, []);
            groups.get(gate).push(moduleId);
          }
          for (const [gate, moduleIds] of groups) for (let start = 0; start < moduleIds.length; start += 8) {
            const requested = (intent.targetIds || [intent.targetId]).filter(Boolean);
            const designated = intent.mode !== "track" || !!c && requested.some(target =>
              ctx.canonicalContact(view, target, ship.id)?.id === c.id);
            const conditional = engagementForecast(view, ship, intent, c && { ...c, fireControl: forecast });
            const orderGate = intent.enabled === false ? "laser-disabled" :
              id && base.addressResolution?.status === "unresolved" ? "designation-unresolved" :
                intent.mode === "track" && !designated ? "not-in-priority-list" : null;
            rows.push({ ...base, weapon: "laser", moduleIds: moduleIds.slice(start, start + 8),
              designation: { mode: intent.mode, listed: designated,
                priorityIndex: c ? requested.findIndex(target => ctx.canonicalContact(view, target, ship.id)?.id === c.id) + 1 || null : null,
                priorityIds: requested.slice(0, 8), omittedPriorities: Math.max(0, requested.length - 8),
                requestedIds: requested.filter(target => target === group.id || !!c && ctx.canonicalContact(view, target, ship.id)?.id === c.id).slice(0, 4) },
              authored: { maxEvidenceAge: intent.maxEvidenceAge ?? null, firePolicy: intent.firePolicy ?? "standard" },
              effective: { maxEvidenceAge: intent.firePolicy === "eliminate" ? intent.maxEvidenceAge ?? null : Math.min(intent.maxEvidenceAge ?? Infinity, 8) },
              current: { at: view.time, status: orderGate ? orderGate === "laser-disabled" ? "disabled" :
                orderGate === "designation-unresolved" ? "unresolved" : "blocked" : gate ? gate.eligible ?
                gate.engagedContactId && gate.engagedContactId !== c?.id ? "engaging-other-contact" : "eligible" : "blocked" :
                !c ? "unresolved" : intent.enabled === false ? "disabled" : "unavailable",
                reasons: orderGate ? [orderGate] : gate?.reasons ?? (!c ? ["designated-track-not-delivered"] : ["current-gates-unavailable"]),
                firstGate: orderGate || (gate?.eligible ?
                  gate.engagedContactId && gate.engagedContactId !== c?.id ? "higher-priority-contact-engaged" : null :
                    gate?.reasons?.[0] ?? (!c ? "designated-track-not-delivered" : "current-gates-unavailable")),
                ...ctx.pick(gate, ["engagedContactId", "engagement", "cadenceReadyAt"]),
                lane: { result: gate?.laneClearance ?? "unknown", ...ctx.pick(gate, ["blocker", "friendlyObstruction"]) },
                probability: gate?.standardProbability ?? null, reach: gate?.reach ?? null },
              conditionalDesignation: { status: conditional.status, reasons: conditional.reasons } });
          }
        }
        const readiness = ship.payloadReadiness?.at === view.time ? ship.payloadReadiness : null;
        for (let start = 0; start < payloads.length; start += 8) {
          const designated = readiness?.requestedId === group.id || !!c && readiness?.localId === c.id;
          rows.push({ ...base, weapon: "payload", moduleIds: payloads.slice(start, start + 8).map(m => m.id),
            designation: { listed: designated, requestedId: readiness?.requestedId ?? ctx.active(ship).contactId ?? null },
            current: readiness && (designated || readiness.reasons.includes("outside-active-strike")) ? readiness : { at: view.time, status: "unavailable",
              reasons: ["not-current-strike-target"], lane: "unchecked-physical-proximity" },
            ...(readiness && designated ? { authored: readiness.authored, effective: { maxEvidenceAge: readiness.evidence.maxAgeSeconds } } : {}) });
        }
        if (!intents.length && !payloads.length) rows.push({ ...base, weapon: null, current: { status: "no-live-weapons", at: view.time } });
      }
    }
    return rows;
  }
const acquisitionFreshSeconds = 30;
const acquisitionOrder = ["friendly-lane", "body-occlusion", "own-shield", "out-of-reach", "covariance-too-large",
    "laser-pointing-arc", "laser-schedule-closed", "stale-age", "designated-not-on-receiver",
    "ranged-track-on-other-receiver", "cue-not-on-receiver", "sensor-cue-misses", "sensor-cue-too-narrow", "no-active-ranging", "no-ranged-estimate",
    "no-current-forecast", "laser-disabled"];
const receiverDiagHelpers = {
  canonicalContact: (view, ship, id) => ctx.canonicalContact(view, ship, id),
  engagementContacts,
  retiredContacts: ship => ship.receivedIntel?.retiredContacts,
};
function sensorApertures(view, ship, command = {}) {
    return deps.ReceiverDiag.sensorApertures(view, ship, command, receiverDiagHelpers);
  }
function cueCard(view, ship) {
    return deps.ReceiverDiag.cueCard(view, ship, receiverDiagHelpers);
  }
function fresherCue(view, ship, aperture, current) {
    if (!current || !(ctx.contactAge(view, current) >= 20)) return null;
    const direction = cueDirection(view, ship, current);
    const candidates = engagementContacts(view, ship).filter(c => c.id !== current.id &&
      deps.Targeting.preferAutoTrack(c, undefined, ship.layer ?? 0, view.time) &&
      (c.deliveredAt ?? c.receivedAt ?? view.time) <= view.time && (c.stateEpoch ?? c.epoch ?? view.time) <= view.time &&
      ctx.contactAge(view, c) >= 0 && ctx.contactAge(view, c) <= 10 &&
      ctx.contactAge(view, current) - ctx.contactAge(view, c) >= 10 &&
      !current.resolvedWith?.includes(c.id) && !c.resolvedWith?.includes(current.id));
    const rows = candidates.flatMap(c => {
      const next = cueDirection(view, ship, c);
      if (!next || !direction) return [];
      const shared = ctx.matchesContact(c, current.id) || ctx.matchesContact(current, c.id);
      const delta = Math.abs(Math.atan2(Math.sin(next.bearing - direction.bearing), Math.cos(next.bearing - direction.bearing)));
      const overlapping = ctx.finite(next.sigma) && ctx.finite(direction.sigma) && delta <= next.sigma + direction.sigma;
      const inWindow = apertureCoverage([aperture], next).covering.length > 0;
      const nearbySector = ctx.finite(aperture.width) && delta <= aperture.width;
      if (!shared && !overlapping && !inWindow && !nearbySector) return [];
      return [{ c, basis: shared ? "delivered-lineage" : overlapping ?
        "overlapping-delivered-angular-uncertainty; identity-unconfirmed" : inWindow ?
          "alternative-in-cued-window; identity-unconfirmed" : "alternative-near-cued-sector; identity-unconfirmed",
      coverage: inWindow ? "covers-delivered-3sigma" : "outside-or-partial-current-window",
      priority: shared ? 0 : overlapping ? 1 : inWindow ? 2 : 3 }];
    }).sort((a, b) => a.priority - b.priority || ctx.contactAge(view, a.c) - ctx.contactAge(view, b.c) ||
      acquisitionCompareId(a.c.id, b.c.id));
    if (!rows.length) return null;
    const { c, basis, coverage } = rows[0];
    return { contactId: c.id, receiverId: ship.id, originalMeasurementAt: ctx.measurementEpoch(c),
      evidenceAgeSeconds: ctx.contactAge(view, c), cueAgeSeconds: ctx.contactAge(view, current), basis, currentApertureCoverage: coverage,
      scope: aperture.groupId ? { sensorGroupId: aperture.groupId } : "shared-hull-sensors",
      meaning: "A fresher delivered option, not proof of the same object. Re-cue only if this is the intended target.",
      correctiveCall: { tool: "draft_edit", snapshotId: ctx.snapshot(view), shipId: ship.id,
        patch: { sensorCue: { moduleId: aperture.moduleId, targetId: c.id } } } };
  }
function sensorCueDiagnostics(view, ship, command = {}) {
    const law = view.rules?.sensing || {}, apertures = sensorApertures(view, ship, command);
    const gain = width => Math.min(law.maxGain ?? 8, 2 * Math.PI / Math.max(law.gainFloorWidth ?? .05, width));
    const n = value => ctx.finite(value) ? +value.toPrecision(6) : null;
    const patch = (command.groups || []).findLast(g => g.shipIds?.includes(ship.id) && g.systems?.sensor);
    return apertures.filter(a => a.authoredCue).map(a => {
      const publicBody = view.bodies.find(b => b.id === a.cue);
      const c = ctx.canonicalContact(view, a.cue, ship.id), module = ship.inventory.find(m => m.id === a.moduleId);
      const s = deps.Commands.moduleSettings(ship, module, patch), group = (patch?.systems?.sensor?.groups ||
        ship.effectiveSensors || ship.systems?.sensor?.groups || []).find(g => g.moduleIds?.includes(module.id));
      const count = (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0 &&
        (!group || group.moduleIds?.includes(m.id))).length;
      const direction = c && cueDirection(view, ship, c);
      const overlap = apertureCoverage([a], direction);
      const duty = s.schedule?.duty ?? (view.rules?.sensing?.targeterDuty ?? .85);
      const owner = ship.systemOwners?.sensor || {}, writtenAt = group ? owner.groups?.at :
        Math.max(...["mode", "targetId", "heading", "width", "schedule"].map(k => owner[k]?.at ?? -Infinity));
      const appliedAt = patch ? view.time : ctx.finite(writtenAt) ? Math.max(writtenAt, a.cueOwner.at ?? -Infinity) :
        a.cueOwner.at ?? null;
      const received = [...(view.source.contacts || []).filter(row => ctx.receiverHoldsContact(view, ship, row, true)),
        ...Object.values(ship.receivedIntel?.contacts || {})]
        .filter(row => ctx.matchesContact(row, a.cue) &&
          !(row.deliveredAt > view.time) && !(ctx.measurementEpoch(row) > view.time));
      const addressed = received.filter(row => row.id === a.cue)
        .sort((a, b) => (ctx.measurementEpoch(b) ?? -Infinity) - (ctx.measurementEpoch(a) ?? -Infinity))[0] || c;
      const epoch = c && ctx.measurementEpoch(c), source = c?.sensorSourceId ?? c?.origin?.observerId ?? c?.sourceId;
      const ids = c?.measurement?.sensorModuleIds ?? c?.sensorModuleIds;
      const ownAperture = source === ship.id && (ids?.includes(module.id) || c?.exposureId?.startsWith(`${module.id}:`));
      const independent = received.filter(row => (row.sensorSourceId ?? row.origin?.observerId ?? row.sourceId) === ship.id &&
        ((row.measurement?.sensorModuleIds ?? row.sensorModuleIds)?.includes(module.id) || row.exposureId?.startsWith(`${module.id}:`)))
        .sort((a, b) => (ctx.measurementEpoch(b) ?? -Infinity) - (ctx.measurementEpoch(a) ?? -Infinity))[0];
      const originalAt = addressed && ctx.measurementEpoch(addressed), independentAt = independent && ctx.measurementEpoch(independent);
      const cueOriginalAgeSeconds = ctx.finite(originalAt) ? Math.max(0, view.time - originalAt) : null;
      const independentAgeSeconds = ctx.finite(independentAt) ? Math.max(0, view.time - independentAt) : null;
      const staleIndependentAcquisition = !publicBody && independentAgeSeconds !== null &&
        independentAgeSeconds > acquisitionFreshSeconds;
      const refreshed = ownAperture && ctx.finite(epoch) && ctx.finite(appliedAt) && epoch > appliedAt;
      const status = publicBody ? "public-body-cue" : patch ? "proposed-cue" : appliedAt === null ? "cue-start-unknown" : refreshed ?
        "cued-hypothesis-detected" : view.time > appliedAt ? "own-aperture-refresh-unconfirmed" : "awaiting-own-aperture-refresh";
      const noise = c?.measuredNoise;
      const expectedSNR = ctx.finite(c?.measuredPower) && ctx.finite(noise) && noise >= 1 && ctx.finite(law.signalScale) ?
        c.measuredPower * law.signalScale * gain(a.width ?? s.width) * count * duty / noise : null;
      const echoPerModule = direction?.rangeKm > 0 && ctx.finite(law.reflection) ? law.reflection * law.moduleCrossSection *
        law.activeReferenceKm ** 2 * gain(a.width) ** 2 * count ** 2 * duty * law.signalScale *
        (law.sensorPower / 10) / direction.rangeKm ** 4 : null;
      const causes = [];
      if (a.cueStatus === "stale-pinned") causes.push("stale-pinned-contact");
      if (a.status !== "active") causes.push(a.status);
      if (direction?.sigma === null || !direction) causes.push("coverage-uncertainty-unknown");
      else if (!overlap.covering.length) causes.push("aperture-does-not-cover-3sigma");
      if (c?.kind === "bearing" && ctx.contactAge(view, c) > 10) causes.push("stale-bearing-parallax-unknown");
      if (ctx.finite(law.minSNR) && (expectedSNR !== null && expectedSNR < 2 * law.minSNR ||
        ctx.finite(c?.measuredSNR) && c.measuredSNR < 2 * law.minSNR)) causes.push("last-received-flux-near-or-below-threshold");
      if (noise > 1) causes.push("delivered-noise-above-thermal");
      if (duty < 1) causes.push("duty-window-gaps");
      return { moduleId: a.moduleId, ...(a.groupId ? { groupId: a.groupId } : {}), cue: a.cue, localId: c?.id ?? null,
        authoredCue: true, cueStatus: a.cueStatus, effectiveWriter: a.effectiveWriter,
        status, scope: publicBody ? "public-body-navigation" : "this-physical-aperture-and-authored-cue",
        cueMeasurementAt: ctx.finite(originalAt) ? originalAt : null, cueOriginalAgeSeconds,
        independentMeasurementAt: ctx.finite(independentAt) ? independentAt : null, independentAgeSeconds,
        staleIndependentAcquisition,
        settingsAppliedAt: appliedAt, lastMeasurementAt: ctx.finite(epoch) ? epoch : null,
        evidenceAgeSeconds: n(c && ctx.contactAge(view, c)), lastMeasurementByThisAperture: !!ownAperture,
        ...(c ? { fresherEvidence: fresherCue(view, ship, a, c) } : {}),
        aperture: { headingRad: n(a.heading), widthRad: a.width ?? s.width ?? null, gain: n(gain(a.width ?? s.width)),
          gainCapped: gain(a.width ?? s.width) >= (law.maxGain ?? 8) * (1 - 1e-9), active: a.status === "active", duty },
        estimate: c ? { ...ctx.pick(c, ["kind", "bearing", "bearingSigma", "x", "y", "vx", "vy", "stateEpoch", "epoch", "positionSigma", "velocitySigma"]),
          ...(Array.isArray(c.covariance) && c.covariance.length === 4 &&
            c.covariance.every(row => Array.isArray(row) && row.length === 4 && row.every(ctx.finite)) ? { covariance: c.covariance } : {}) } : null,
        coverage: { status: !direction || direction.sigma === null ? "unknown" : overlap.covering.length ? "covers-3sigma" : "partial-or-missed",
          sigmaRad3: n(direction?.sigma), rangeKm: n(direction?.rangeKm),
          basis: c?.covariance ? "CV covariance propagated from delivered state epoch, conservative 3sigma bounding angle; not detection probability" :
            "Delivered scalar 3sigma angle; not detection probability",
          ...(c?.kind === "bearing" ? { unmodelled: "Range/parallax/emitter motion since bearing are unknown; angular 3sigma alone is not current coverage." } : {}) },
        snr: { quantity: "expected-received-flux-not-coded-echo", expected: n(expectedSNR), threshold: law.minSNR ?? null, lastMeasured: n(c?.measuredSNR),
          lastMeasuredChannel: ctx.measurementChannel(c),
          basis: "Conditional on unchanged last received flux/noise, not current detection or active echo. Target emission, range and noise may have changed.",
          activeEcho: { expectedPerLiveModuleNoJam: n(echoPerModule),
            expected: null, reason: direction?.rangeKm > 0 ? "Target live reflecting module count and current jam are unknown." : "Bearing-only: range and reflecting hardware unknown." } },
        likelyCauses: publicBody ? [] : causes.slice(0, 5),
        unknownCauses: publicBody ? "Public ephemeris tracking is not a contact-detection claim." :
          "Refresh is unconfirmed only for this physical aperture/cue. Fresh associated or relayed measurements remain usable; missing aperture provenance is not a missing detection or disappearance.",
        recovery: publicBody ? "Keep the public body cue for body navigation; explicitly cue a delivered contact to acquire that contact." :
          "Inspect the delivered measurement age/provenance separately; widen for reacquisition, re-cue fresh evidence or add off-angle coverage. Narrowing below pi/4 adds no gain." };
    });
  }
function sensorCueSummary(view, limit = 3) {
    const rows = view.own.filter(s => s.alive !== false).flatMap(s => sensorCueDiagnostics(view, s).filter(c =>
      c.cueStatus === "stale-pinned" || c.staleIndependentAcquisition || c.status === "own-aperture-refresh-unconfirmed" ||
        c.fresherEvidence).map(c => ({ shipId: s.id, moduleId: c.moduleId, groupId: c.groupId, cue: c.cue,
        localId: c.localId, cueStatus: c.cueStatus, effectiveWriter: c.effectiveWriter,
        status: c.status, scope: c.scope, settingsAppliedAt: c.settingsAppliedAt, lastMeasurementAt: c.lastMeasurementAt,
        evidenceAgeSeconds: c.evidenceAgeSeconds,
        cueOriginalAgeSeconds: c.cueOriginalAgeSeconds, independentAgeSeconds: c.independentAgeSeconds,
        ...(c.staleIndependentAcquisition ? { warning: "stale independent acquisition" } : {}),
        ...(c.fresherEvidence || c.cueStatus === "stale-pinned" ? { code: "SENSOR_CUE_STALE", fresherEvidence: c.fresherEvidence } : {}),
        likelyCauses: c.likelyCauses, inspect: { kind: "ship", id: s.id, facet: "acquisition" } })));
    rows.sort((a, b) => Number(!!b.fresherEvidence) - Number(!!a.fresherEvidence) ||
      Number(b.cueStatus === "stale-pinned") - Number(a.cueStatus === "stale-pinned"));
    return rows.length ? { count: rows.length, rows: rows.slice(0, limit), omitted: Math.max(0, rows.length - limit),
      recovery: "Inspect this aperture/cue and delivered evidence separately. Fresh associated/relayed evidence is not excluded; widen, re-cue or add off-angle coverage." } : null;
  }
const spectralRules = deps.OrdinaryRules.law.spectralLaw;
const viewJamCeiling = view => view.rules.sensing?.jamCeiling ?? spectralRules.jamCeiling;
function jammingSummary(view, ship, command = {}) {
    command ??= {};
    const patch = command.groups?.findLast(g => g.shipIds?.includes(ship.id)), groups = new Map(),
      ceiling = viewJamCeiling(view);
    for (const m of ship.inventory || []) if (m.type === "deceiver" && m.hp > 0 && !m.payloadId) {
      const settings = deps.Commands.moduleSettings(ship, m, patch), owner = deps.Commands.moduleOwner(ship, m, "effect", patch, view.time);
      const key = JSON.stringify([settings, owner]);
      if (!groups.has(key)) groups.set(key, { settings, owner, moduleIds: [] });
      groups.get(key).moduleIds.push(m.id);
    }
    if (!groups.size) return null;
    const local = engagementContacts(view, ship).filter(c => ctx.finite(ctx.contactAge(view, c)) && ctx.contactAge(view, c) >= 0 &&
      ctx.contactAge(view, c) <= 180 && ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time);
    const rows = [...groups.values()].map(({ settings: s, owner, moduleIds }) => {
      const sch = s.schedule || { period: 2, duty: 1, phase: 0 };
      const valid = [sch.period, sch.duty, sch.phase].every(ctx.finite) && sch.period > 0 && sch.duty >= 0 && sch.duty <= 1;
      let phase = valid ? ((view.time - sch.phase) % sch.period + sch.period) % sch.period : null;
      if (valid && sch.period - phase < 1e-9) phase = 0;
      const on = valid ? sch.duty >= 1 || sch.duty > 0 && phase < sch.period * sch.duty - 1e-9 : null;
      const configured = s.enabled !== false && s.effect === "jam" && ["fixed", "track"].includes(s.mode) && valid && sch.duty > 0;
      const cue = s.mode === "track" ? ctx.canonicalContact(view, s.targetId, ship.id) ||
        view.bodies.find(b => b.id === s.targetId) : null;
      const direction = cue && contactDirection(view, ship, cue);
      const heading = s.mode === "fixed" ? s.heading : direction?.bearing ??
        (cue && [cue.x, cue.y, ship.x, ship.y].every(ctx.finite) ? Math.atan2(cue.y - ship.y, cue.x - ship.x) : null);
      const noise = (configured && ctx.finite(heading) && ctx.finite(s.width) && deps.Spectral) ?
        local.filter(c => c.kind === "track" && [c.x, c.y, c.vx, c.vy].every(ctx.finite) &&
          (c.layer ?? 0) === (ship.layer ?? 0))
          .map(c => {
            const d = contactDirection(view, ship, c);
            if (!d || !ctx.finite(d.rangeKm) || !(d.rangeKm > 0)) return null;
            const angle = Math.abs(Math.atan2(Math.sin(d.bearing - heading), Math.cos(d.bearing - heading)));
            const sigma = ctx.finite(d.sigma) ? d.sigma : null;
            const coverage = s.width >= 2 * Math.PI ? "within" : sigma === null ? "unknown" :
              angle - sigma > s.width / 2 ? "outside" : angle + sigma <= s.width / 2 ? "within" : "partial";
            const share = inWindow => deps.Spectral.jamNoise(deps.Spectral.jamAt(moduleIds.length, d.rangeKm, {
              jammerWidth: s.width, rxWidth: inWindow ? 2 * Math.PI / 8 : 2 * Math.PI,
              signalScale: view.rules.sensing?.signalScale ?? 2000000,
            }), spectralRules);
            return { contactId: c.id, evidenceAgeSeconds: ctx.contactAge(view, c), rangeKm: d.rangeKm, coverage,
              noiseFloor: on === false || coverage === "outside" ? [1, 1] :
                [coverage === "within" ? 1 + share(false) : 1, 1 + share(true)] };
          }).filter(Boolean) : [];
      return { moduleIds: moduleIds.slice(0, 4), omittedModuleIds: Math.max(0, moduleIds.length - 4), count: moduleIds.length,
        effect: s.effect ?? "none", mode: s.mode, targetId: s.targetId ?? null, heading: ctx.finite(heading) ? heading : null,
        width: s.width, schedule: sch, owner, configured, onNow: configured ? on : false,
        nextOnAt: !configured ? null : on ? view.time : view.time + sch.period - phase,
        ...((configured && deps.Spectral) && ctx.finite(s.width) ? { noiseReference: {
          rangeKm: 10000, whenOnInsideArc: [2 * Math.PI, 2 * Math.PI / 8].map(rxWidth =>
            1 + deps.Spectral.jamNoise(deps.Spectral.jamAt(moduleIds.length, 10000, {
              jammerWidth: s.width, rxWidth, signalScale: view.rules.sensing?.signalScale ?? 2000000,
            }), spectralRules)) } } : {}),
        noise: noise.slice(0, 2), omittedNoiseTargets: Math.max(0, noise.length - 2) };
    });
    const contributions = new Map();
    for (const r of rows) for (const n of r.noise) {
      if (!contributions.has(n.contactId)) contributions.set(n.contactId, { contactId: n.contactId,
        evidenceAgeSeconds: n.evidenceAgeSeconds, rangeKm: n.rangeKm, noiseFloor: [1, 1] });
      const combined = contributions.get(n.contactId);
      combined.noiseFloor = combined.noiseFloor.map((v, i) => 1 + Math.min(ceiling, v - 1 + n.noiseFloor[i] - 1));
    }
    if (rows.some(r => r.configured && r.onNow && r.heading === null))
      for (const n of contributions.values()) n.noiseFloor[1] = 1 + ceiling;
    return ctx.compactNumbers({ shipId: ship.id, at: view.time,
      scope: patch?.systems?.deceiver ? "next-boundary-draft-not-installed" : "standing",
      groups: rows.slice(0, 4), projectedNoise: [...contributions.values()],
      totalGroups: rows.length, omittedGroups: Math.max(0, rows.length - 4),
      configured: rows.some(r => r.configured), onNow: rows.some(r => r.onNow),
      basis: `Own source-epoch schedules; periodic absolute phases, not delayed enable. Draft clocks describe next seal, not applied emission. Conditional unoccluded v18 noise at delivered target centres; receiver aperture unknown (sidelobe-to-gain8). 10000km reference assumes an in-arc receiver, not known occupancy. Group contributions combine under cap; other hulls/noise and propagation unassessed. Arc uses delivered 3σ. Home-on-jam can strengthen a pooled return; no promised detection denial. Thermal1, jam cap${ceiling}.`,
      inspect: { kind: "ship", id: ship.id, facet: "jamming" } });
  }
function jammingWarnings(view, command = {}) {
    command ??= {};
    if (view.scope !== "commander") return [];
    const inbound = view.own.filter(s => s.alive !== false && ctx.operational(s, "warhead")).filter(s => {
      const patch = command.groups?.findLast(g => g.shipIds?.includes(s.id)), f = patch?.flight || s.flight;
      if (f?.mode === "strike" || f?.legs?.some(l => l.mode === "strike")) return true;
      const site = view.bodies.find(b => b.id === view.source.scenario?.bodyId);
      if (!site || (s.layer ?? 0) !== (site.layer ?? 0)) return false;
      const dx = site.x - s.x, dy = site.y - s.y;
      return [dx, dy, s.vx, s.vy, site.vx ?? 0, site.vy ?? 0].every(ctx.finite) &&
        dx * (s.vx - (site.vx ?? 0)) + dy * (s.vy - (site.vy ?? 0)) > 0;
    });
    const jammers = view.own.filter(s => s.alive !== false).map(s => jammingSummary(view, s, command)).filter(Boolean);
    if (!inbound.length || !jammers.length || jammers.some(j => j.configured)) return [];
    return [{ code: "JAM_SCREEN_NOT_SCHEDULED", blocking: false, mustSee: true,
      shipIds: jammers.slice(0, 8).map(j => j.shipId), omittedJammerHulls: Math.max(0, jammers.length - 8),
      payloadShipIds: inbound.slice(0, 8).map(s => s.id),
      omittedPayloadHulls: Math.max(0, inbound.length - 8),
      message: "Own payloads are inbound or assigned strike intent, but no surviving deceiver has a positive-duty jam order. Conditional captain choices are not a scheduled screen.",
      recovery: "For a screen use systems.deceiver:{mode:'jam',targetId:DELIVERED_OR_PUBLIC_ID,width:0.35}, or heading in radians. Validate then seal. Default continuous, flight unchanged. Inspect ship jamming for effective groups, clocks and conditional noise." }];
  }
function sensingDiagnostics(view, ship) {
    const cues = new Map(sensorCueDiagnostics(view, ship).map(row => [row.moduleId, row]));
    return sensorApertures(view, ship).map(a => {
      const module = ship.inventory.find(m => m.id === a.moduleId), settings = deps.Commands.moduleSettings(ship, module);
      const owners = Object.fromEntries(["mode", "targetId", "active", "heading", "width", "schedule"]
        .map(field => [field, ctx.pick(deps.Commands.moduleOwner(ship, module, field, null, view.time) || {}, ["kind", "id", "at"])]));
      const cue = cues.get(a.moduleId);
      const control = ctx.sensorControl(view, ship, a);
      if (cue) return { shipId: ship.id, mode: a.mode, activity: a.status, owners, control, ...cue };
      const latest = view.contacts.filter(c => ctx.receiverHoldsContact(view, ship, c) &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time && ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time &&
        (c.sensorSourceId ?? c.sourceId ?? c.origin?.observerId) === ship.id &&
        ((c.measurement?.sensorModuleIds ?? c.sensorModuleIds)?.includes(module.id) || c.exposureId?.startsWith(`${module.id}:`)))
        .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a))[0];
      return { shipId: ship.id, moduleId: module.id, ...(a.groupId ? { groupId: a.groupId } : {}),
        mode: a.mode, activity: a.status, status: a.status, owners, control, cue: a.cue ?? null,
        ...ctx.pick(a, ["cueStatus", "effectiveWriter"]),
        aperture: { headingRad: ctx.finite(a.heading) ? +a.heading.toPrecision(6) : null, widthRad: a.width,
          active: a.status === "active", schedule: settings.schedule ? ctx.pick(settings.schedule, ["period", "duty", "phase"]) : null,
          basis: "Own programmed/conditional pointing; automatic acquisition may change it. Not measured detector coverage." },
        lastMeasurementAt: latest ? ctx.measurementEpoch(latest) : null,
        evidenceAgeSeconds: latest ? ctx.contactAge(view, latest) : null,
        lastLocalId: latest?.id ?? null, detectionSinceSettings: "not-assessed-without-explicit-track-cue",
        recovery: "Inspect acquisition for receiver-local contact coverage, or author an explicit track cue for uncertainty/SNR diagnostics." };
    });
  }
function ownNoiseReports(view, ship) { return deps.ReceiverDiag.ownNoiseReports(view, ship); }
function activeEchoBeams(view, ship) { return deps.ReceiverDiag.activeEchoBeams(view, ship, receiverDiagHelpers); }
function jammedEchoReference(view, ship, noise, contact) {
    return deps.ReceiverDiag.jammedEchoReference(view, ship, noise, contact, receiverDiagHelpers);
  }
function receiverNoiseDiagnostic(view, ship) {
    return deps.ReceiverDiag.receiverNoiseDiagnostic(view, ship, receiverDiagHelpers);
  }
function sensorTrustAnomalies(ship, view) {
    const h = ship.sensorHealth, reasons = [];
    if (!h) return reasons;
    if (h.measuredNoise >= 5) reasons.push("jammed");
    if (h.conflicting > 0) reasons.push("conflict");
    if (!h.excluded && h.unpaired > 0) {
      const peerTracks = ship.contactPictureOwnerId == null ? [] : view.own
        .filter(peer => peer.id !== ship.id && peer.alive !== false && !peer.sensorHealth?.excluded &&
          peer.contactPictureOwnerId === ship.contactPictureOwnerId)
        .flatMap(peer => peer.sensorHealth?.contributingTracks || []);
      if ((h.unpaired >= 2 || peerTracks.length) && view.contacts.some(c =>
        c.kind === "track" && c.crossFix?.status === "localized" && c.crossFix.originCount >= 2 && !c.crossFix.suspect &&
        c.crossFix.lastRayEpoch <= view.time && view.time - c.crossFix.lastRayEpoch <= 8 &&
        ctx.receiverHoldsContact(view, ship, c) && (h.unpaired >= 2 || peerTracks.includes(c.id))))
        reasons.push("unpaired");
    }
    return reasons;
  }
function receiverNoiseWarning(view) {
    const live = view.own.filter(s => s.alive !== false && ctx.operational(s, "sensor") && !s.sensorHealth?.excluded);
    const anomalous = live.flatMap(s => {
      const reasons = sensorTrustAnomalies(s, view);
      return reasons.length ? [{ shipId: s.id, reasons, contributingTracks: s.sensorHealth.contributingTracks || [] }] : [];
    });
    if (anomalous.length) return { code: "SENSOR_TRUST_ANOMALY", blocking: false, count: anomalous.length,
      shipId: anomalous[0].shipId, [ctx.reviewSubjects]: anomalous.map(row => row.shipId),
      message: anomalous.slice(0, 3).map(({ shipId, reasons, contributingTracks }) => {
        const tracks = contributingTracks.slice(0, 3).join(", ");
        const omitted = contributingTracks.length - 3;
        return `${shipId}: ${reasons.join(", ")}; contributes to ${tracks || "no shared fixes"}${omitted > 0 ? ` (+${omitted} more)` : ""}.`;
      }).join("\n"),
      recovery: "Inspect sensing before excluding a receiver; listed fixes would lose its rays.",
      inspect: { kind: "ship", id: anomalous[0].shipId, facet: "sensing" } };
    const rows = live.map(s => receiverNoiseDiagnostic(view, s)).filter(Boolean);
    return rows.length ? { code: "RECEIVER_JAM_NOISE", blocking: false, count: rows.length,
      message: rows.slice(0, 3).map(r => `${r.shipId}: ${r.status}; noise ${ctx.r1(r.noiseMultiple)}× thermal at t=${r.observedAt} (age ${ctx.r1(r.ageSeconds)}s); ${r.rangedLaserSolution}`).join("\n"),
      omittedReceivers: Math.max(0, rows.length - 3),
      recovery: "Inspect ship noise: conditional burn-through, delivered jam bearings and hardware-feasible recovery. A stronger bearing is not range.",
      inspect: { kind: "ship", id: rows[0].shipId, facet: "noise" },
      allReceivers: { kind: "ship", facet: "noise" } } : null;
  }
function hardwareCapabilityWarning(view) {
    if (view.source.phase === "deployment") return null;
    const live = view.own.filter(s => s.alive !== false), types = { sensors: ["sensor"], weapons: ["laser", "warhead"], shields: ["shield"] };
    const count = (ship, kinds) => (ship.inventory || []).filter(m => m.hp > 0 && !m.payloadId && kinds.includes(m.type)).length;
    const missing = Object.entries(types).filter(([, kinds]) => !live.some(s => count(s, kinds)) &&
      view.own.some(s => (s.inventory || []).some(m => kinds.includes(m.type) && m.hp <= 0))).map(([name]) => name);
    if (!missing.length) return null;
    const remaining = live.map(s => ({ shipId: s.id, hardware: Object.fromEntries([...new Set((s.inventory || [])
      .filter(m => m.hp > 0 && !m.payloadId).map(m => m.type))].map(type => [type, count(s, [type])])) }));
    const surviving = {};
    for (const row of remaining) for (const [type, n] of Object.entries(row.hardware)) surviving[type] = (surviving[type] || 0) + n;
    return { code: "HARDWARE_CAPABILITY_LOST", blocking: false, missing,
      message: `NO LIVE ${missing.join("/").toUpperCase()}. Surviving hardware: ${Object.entries(surviving)
        .map(([type, n]) => `${n} ${type}`).join(", ") || "none"}. Orders cannot restore destroyed hardware.`,
      surviving, remaining: remaining.slice(0, 4), omittedHulls: Math.max(0, remaining.length - 4),
      recovery: "Only surviving hardware can act; propulsion/capture may remain. Installed sensor/weapon/shield presets cannot act without their modules. Geometry forecasts do not certify survival.",
      inspect: { kind: "ship", facet: "conditions" } };
  }
function contactDirection(view, ship, c) {
    if (c.kind === "bearing") {
      const bearing = c.bearing ?? c.angle;
      const sigma = c.bearingSigma ?? c.sigma;
      return ctx.finite(bearing) ? { bearing, sigma: ctx.finite(sigma) ? 3 * sigma : null, rangeKm: null } : null;
    }
    if (![c.x, c.y].every(ctx.finite)) return null;
    const dt = view.time - (c.stateEpoch ?? c.epoch ?? ctx.measurementEpoch(c) ?? view.time), age = ctx.contactAge(view, c) ?? 0;
    const x = c.x + (c.vx || 0) * dt - ship.x, y = c.y + (c.vy || 0) * dt - ship.y, range = Math.hypot(x, y);
    return { bearing: Math.atan2(y, x), sigma: ctx.finite(c.positionSigma) && ctx.finite(c.velocitySigma) ?
      Math.atan2(3 * (c.positionSigma + c.velocitySigma * age), range) : null,
      rangeKm: range, sigmaKm: (c.positionSigma || 0) + (c.velocitySigma || 0) * age };
  }
function cueDirection(view, ship, c) {
    return deps.Reflexes.cueDirection(ship, c, view.time, ctx.measurementEpoch(c));
  }
function apertureCoverage(apertures, direction) {
    const active = apertures.filter(a => a.status === "active");
    if (!direction || !active.length) return { covering: [], best: null, active: active.length };
    const rows = active.map(a => {
      const offset = a.width >= 2 * Math.PI - 1e-9 || !ctx.finite(a.heading) ? 0 :
        Math.abs(Math.atan2(Math.sin(direction.bearing - a.heading), Math.cos(direction.bearing - a.heading)));
      return { moduleId: a.moduleId, offsetRad: +offset.toFixed(3), halfWidthRad: +(a.width / 2).toFixed(3),
        covers: direction.sigma !== null && (a.width >= 2 * Math.PI - 1e-9 || offset + direction.sigma <= a.width / 2 + 1e-9) };
    });
    return { covering: rows.filter(r => r.covers).map(r => r.moduleId), active: active.length,
      best: rows.sort((a, b) => Number(b.covers) - Number(a.covers) || (a.offsetRad - a.halfWidthRad) - (b.offsetRad - b.halfWidthRad))[0] };
  }
function acquisitionDiagnostic(view, ship) {
    const standing = ctx.laserIntents(ship), enabled = standing.filter(i => i.enabled !== false);
    const report = ship.fireControl || view.source.turnReport?.ships?.[ship.id]?.fireControl;
    const pulses = ctx.finite(report?.pulsesEmitted) ? report.pulsesEmitted : null;
    const contacts = engagementContacts(view, ship).filter(c => (c.layer ?? 0) === (ship.layer ?? 0) &&
      (ctx.contactAge(view, c) ?? Infinity) <= acquisitionFreshSeconds && ["bearing", "track"].includes(c.kind));
    const apertures = sensorApertures(view, ship), ranging = apertures.some(a => a.status === "active");
    const fireCap = intent => intent.firePolicy === "eliminate" ? intent.maxEvidenceAge ?? Infinity : Math.min(intent.maxEvidenceAge ?? Infinity, 8);
    const cap = enabled.length ? Math.max(...enabled.map(fireCap)) : 8;
    const reasons = new Map(), add = (reason, contactId, detail = {}) => {
      if (!reasons.has(reason)) reasons.set(reason, { reason, hypotheses: new Set(), example: { ...(contactId ? { contactId } : {}), ...detail } });
      if (contactId) reasons.get(reason).hypotheses.add(contactId);
    };
    const r2 = n => ctx.finite(n) ? Math.round(n * 100) / 100 : null;
    let eligibleNow = 0;
    for (const c of contacts) {
      const age = ctx.contactAge(view, c), direction = contactDirection(view, ship, c);
      const coverage = apertureCoverage(apertures, direction);
      let needsRefresh = false;
      if (c.kind === "bearing") {
        add("no-ranged-estimate", c.id, { ageSeconds: ctx.r1(age), ...(ctx.finite(direction?.bearing) ? { bearing: r2(direction.bearing), sigmaRad3: r2(direction.sigma) } : {}) });
        needsRefresh = true;
      } else {
        const forecast = boundaryFireForecast(view, c, ship);
        if (ctx.finite(age) && age > cap) { add("stale-age", c.id, { ageSeconds: ctx.r1(age), fireCapSeconds: cap }); needsRefresh = true; }
        if (forecast?.eligible) eligibleNow++;
        else if (forecast) for (const reason of forecast.reasons || []) {
          const blocker = forecast.blocker || forecast.batteries?.find(b => b.blocker)?.blocker;
          if (reason === "pulse-reach") add("out-of-reach", c.id, { rangeKm: ctx.r1(direction?.rangeKm),
            ...(forecast.reach ? { shortfallKm: ctx.r1(forecast.reach.shortfallKm), reachKm: ctx.r1(forecast.reach.limitKm) } : {}) });
          else if (reason === "hit-probability-floor") { add("covariance-too-large", c.id, { sigmaKm: ctx.r1(direction?.sigmaKm), rangeKm: ctx.r1(direction?.rangeKm),
            ...(ctx.finite(forecast.estimatedHitProbability) ? { hitProbability: r2(forecast.estimatedHitProbability) } : {}) }); needsRefresh = true; }
          else if (reason === "friendly-beam-obstruction" || reason === "target-occluded" && ["friendly-navigation", "friendly-hull"].includes(blocker?.kind))
            add("friendly-lane", c.id, { blockerId: blocker?.id ?? forecast.batteries?.find(b => b.friendlyObstruction)?.friendlyObstruction.blocker?.id ?? null });
          else if (reason === "target-occluded") add("body-occlusion", c.id, { blockerId: blocker?.id ?? null, blockerKind: blocker?.kind ?? null });
          else if (reason === "own-active-shield") add("own-shield", c.id);
          else if (reason === "pointing-arc") add("laser-pointing-arc", c.id);
          else if (reason === "schedule-closed") add("laser-schedule-closed", c.id);
          else if (["stale-track", "max-evidence-age"].includes(reason)) { add("stale-age", c.id, { ageSeconds: ctx.r1(age), fireCapSeconds: cap }); needsRefresh = true; }
          else if (reason === "ranged-track-required") { add("no-ranged-estimate", c.id); needsRefresh = true; }
        }
        else add("no-current-forecast", c.id);
      }
      if (needsRefresh) {
        if (!ranging) add("no-active-ranging", c.id);
        else if (!coverage.covering.length && coverage.best) add(coverage.best.offsetRad > coverage.best.halfWidthRad ?
          "sensor-cue-misses" : "sensor-cue-too-narrow", c.id, { moduleId: coverage.best.moduleId,
          offsetRad: coverage.best.offsetRad, halfWidthRad: coverage.best.halfWidthRad, sigmaRad3: r2(direction.sigma),
          ...(c.kind === "bearing" && age > 10 ? { bearingAgeSeconds: ctx.r1(age), parallax: "unknown: bearing-only range is unknown, so emitter motion and own motion since the bearing can move it outside a narrow cue" } : {}) });
      }
    }
    for (const a of apertures.filter(a => a.status === "cue-not-on-receiver")) add("cue-not-on-receiver", a.cue, { moduleId: a.moduleId });
    for (const intent of enabled.filter(i => i.mode === "track"))
      for (const id of (intent.targetIds || [intent.targetId]).filter(Boolean)) if (!ctx.canonicalContact(view, id, ship.id)) {
        const holders = view.scope === "commander" ? view.own.filter(s => s.id !== ship.id && view.contacts.some(c =>
          ctx.receiverHoldsContact(view, s, c) && ctx.matchesContact(c, id))).map(s => s.id) : [];
        add("designated-not-on-receiver", id, { moduleIds: intent.moduleIds.slice(0, 4), ...(holders.length ? { heldBy: holders.slice(0, 3) } : {}) });
      }
    if (view.scope === "commander" && !contacts.some(c => c.kind === "track" && (ctx.contactAge(view, c) ?? Infinity) <= cap)) {
      for (const c of view.contacts) {
        if (c.kind !== "track" || c.mergedInto || c.supersededBy || (c.layer ?? 0) !== (ship.layer ?? 0) ||
            ctx.receiverHoldsContact(view, ship, c) || (ctx.contactAge(view, c) ?? Infinity) > 8 ||
            !ctx.finite(c.deliveredAt) || c.deliveredAt > view.time) continue;
        const holder = view.own.find(s => ctx.receiverHoldsContact(view, s, c));
        if (!holder) continue;
        add("ranged-track-on-other-receiver", c.id, { heldBy: holder.id, ageSeconds: ctx.r1(ctx.contactAge(view, c)) });
        break;
      }
    }
    if (standing.length && !enabled.length) add("laser-disabled", null);
    const edit = view.scope === "commander" ? "draft_edit" : "stage_orders";
    const recovery = (reason, ex) => ({
      "friendly-lane": () => `Own hull ${ex.blockerId ?? "?"} is in the lane: separate laterally; inspect ship facet:engagement for the clearance.`,
      "body-occlusion": () => `${ex.blockerId ?? "A body"} blocks line of sight: change geometry; fire-control-detail has the clear-sight recoveryForecast.`,
      "own-shield": () => ctx.rejectionHints["own-active-shield"],
      "out-of-reach": () => `Close range${ctx.finite(ex.shortfallKm) ? ` by ≥${ex.shortfallKm} km` : ""} or retarget a nearer delivered track.`,
      "covariance-too-large": () => "Hit probability below the floor: refresh with a covering active aperture or close range.",
      "laser-pointing-arc": () => ctx.rejectionHints["pointing-arc"],
      "laser-schedule-closed": () => "Laser schedule window closed: open it (schedule duty 1) or wait.",
      "stale-age": () => `Ranged support older than the ${ex.fireCapSeconds ?? 8} s fire cap: keep a covering active aperture on it.`,
      "designated-not-on-receiver": () => `Laser target ${ex.contactId} is not delivered to ${ship.id}${ex.heldBy ? ` (held by ${ex.heldBy.join(", ")})` : ""}: use this hull's local ID (inspect contact facet:addresses) or await a delivered relay.`,
      "ranged-track-on-other-receiver": () => `${ex.heldBy} holds fresh ranged ${ex.contactId}; fire control needs a copy delivered to ${ship.id} (inspect contact facet:addresses, relay/sensor geometry).`,
      "cue-not-on-receiver": () => `Sensor ${ex.moduleId} cue ${ex.contactId} is not a delivered address on ${ship.id}: re-cue with this hull's local ID.`,
      "sensor-cue-misses": () => `No active aperture covers it: ${ex.moduleId} is ${ex.offsetRad} rad off (half-width ${ex.halfWidthRad}, 3σ ${ex.sigmaRad3}). ${edit} sensor mode:'track' on this hull's ID with a width covering offset+uncertainty, or keep a broad aperture for reacquisition.`,
      "sensor-cue-too-narrow": () => `${ex.moduleId} points at it but its half-width ${ex.halfWidthRad} rad is narrower than offset ${ex.offsetRad} + 3σ ${ex.sigmaRad3}${ex.bearingAgeSeconds ? `; the ${ex.bearingAgeSeconds} s bearing has unknown parallax` : ""}: ${edit} a wider sensor width (or 2π search) until a ranged return refreshes it.`,
      "no-active-ranging": () => `No active ranging aperture on ${ship.id}: ${edit} an installed sensor active:true (exposes it) or rely on delivered relays.`,
      "no-ranged-estimate": () => "Bearing-only: no range, so lasers cannot fire. A covering active aperture, a delivered ranged relay or a qualified passive fix can supply range.",
      "no-current-forecast": () => "No boundary fire forecast for this track; preview_draft re-evaluates it.",
      "laser-disabled": () => `Lasers disabled: ${edit} systems.laser enabled:true.`,
    }[reason]?.() ?? null);
    const rows = [...reasons.values()].sort((a, b) => acquisitionOrder.indexOf(a.reason) - acquisitionOrder.indexOf(b.reason))
      .map(row => ({ reason: row.reason, hypotheses: row.hypotheses.size, example: row.example, recovery: recovery(row.reason, row.example) }));
    const families = {};
    for (const t of report?.targets || []) for (const [reason, n] of Object.entries(t.withheld || {})) {
      const family = ctx.rejectionFamily(reason);
      families[family] = (families[family] || 0) + n;
    }
    const bottleneck = acquisitionLine(view, ship);
    const applies = enabled.length > 0 && contacts.length > 0 && !eligibleNow && (pulses === 0 || !!bottleneck?.missingMeasurement);
    const fireGates = fireGateView(view, ship);
    const result = { shipId: ship.id, at: view.time, applies, armed: enabled.length > 0, pulsesLastWindow: pulses,
      window: [report?.startTime ?? null, report?.endTime ?? null],
      freshEnemy: { bearings: contacts.filter(c => c.kind === "bearing").length, tracks: contacts.filter(c => c.kind === "track").length,
        maxAgeSeconds: acquisitionFreshSeconds },
      ...(eligibleNow ? { eligibleNow } : {}),
      reasons: rows.slice(0, 8), omittedReasons: Math.max(0, rows.length - 8),
      apertures: apertures.slice(0, 6), omittedApertures: Math.max(0, apertures.length - 6),
      ...(() => { const cues = sensorCueDiagnostics(view, ship); return cues.length ? {
        cueStatuses: cues.reduce((counts, cue) => { counts[cue.status] = (counts[cue.status] || 0) + 1; return counts; }, {}),
        cues: cues.slice(0, 3).map(cue => ({
          ...ctx.pick(cue, ["moduleId", "cue", "status", "settingsAppliedAt", "evidenceAgeSeconds"]),
          coverage: cue.coverage.status,
          snr: { conditional: cue.snr.expected, threshold: cue.snr.threshold },
        })),
        omittedCues: Math.max(0, cues.length - 3), cueDetails: { kind: "ship", id: ship.id, facet: "sensing" } } : {}; })(),
      ...(Object.keys(families).length ? { windowRejections: Object.entries(families).sort((a, b) => ctx.actionable(b[0]) - ctx.actionable(a[0]) || b[1] - a[1])
        .slice(0, 3).map(([reason, evaluations]) => ({ reason, evaluations })) } : {}),
      basis: "Receiver-local delivered hypotheses ≤30 s old, own sensor/laser orders and this boundary's conditional fire forecasts. Aperture coverage is current geometry with 3σ, not a detection guarantee; bearing parallax is unknown.",
      ...(fireGates ? { fireGates } : {}),
      details: { kind: "ship", id: ship.id, facet: "engagement" } };
    if (bottleneck) result.bottleneck = ctx.pick(bottleneck, ["missingMeasurement", "line", "measurementAt", "sustained", "inspect", "ranging"]);
    // Replace the envelope's four-byte null data with the diagnostic, retaining room for next.
    const budget = 4095 - ctx.bytes({ schemaVersion: 1, snapshotId: ctx.snapshot(view),
      kind: "ship", id: ship.id, facet: "acquisition", data: null, next: null }) + 4;
    if (ctx.bytes(result) > budget && result.apertures.length)
      result.apertureDetails = { kind: "orders", id: ship.id, facet: "full" };
    while (ctx.bytes(result) > budget && result.apertures.length) {
      result.apertures.pop(); result.omittedApertures++;
    }
    while (ctx.bytes(result) > budget && result.cues?.length) {
      result.cues.pop(); result.omittedCues++;
    }
    return result;
  }
function acquisitionSummary(view) {
    const rows = view.own.filter(s => s.alive !== false).map(s => acquisitionDiagnostic(view, s)).filter(d => d.applies);
    return rows.length ? { hulls: rows.length, rows: rows.slice(0, 3).map(d => ({ shipId: d.shipId,
      reasons: d.reasons.slice(0, 3).map(r => r.reason), inspect: { tool: "inspect", kind: "ship", id: d.shipId, facet: "acquisition" } })),
      omitted: Math.max(0, rows.length - 3) } : null;
  }
function sensorWriter(ship, module) {
    const explicit = ship.systems?.sensor?.groups?.find(g => g.moduleIds?.includes(module.id));
    const { mode, targetId } = deps.Commands.moduleSettings(ship, module);
    const inactiveFields = mode === "track" || mode === "auto" && targetId ? ["heading"] :
      ["fixed", "auto"].includes(mode) ? ["targetId"] : [];
    const fields = Object.fromEntries(["mode", "targetId", "active", "heading", "width", "schedule"].map(field => {
      const owner = deps.Commands.moduleOwner(ship, module, field);
      return [field, owner?.kind === "preset" ? `${owner.source || "captain"}/${owner.id}` :
        `${owner?.kind || "commander"}${owner?.id ? ":" + owner.id : ""}`];
    }));
    const conditional = (ship.captain?.program?.responses || []).filter(r => [...deps.Commands.responseScope(r, ship)]
      .some(([field, scope]) => field.startsWith("sensor.") && scope.moduleIds.has(module.id)));
    return { fields, ...(explicit ? { explicitGroup: explicit.id, shadowsHull: true } : {}),
      inactiveFields, setBy: [...new Set(Object.entries(fields).filter(([field]) => !inactiveFields.includes(field)).map(([, owner]) => owner))],
      ...(conditional.length ? { conditionalWriters: conditional.slice(0, 2).map(r => ({ id: r.id, when: r.when })),
        omittedConditionalWriters: Math.max(0, conditional.length - 2) } : {}) };
  }
const acquisitionPicture = ship => ship.contactPictureOwnerId ?? ship.receivedIntel?.contactsSource?.ownerId ?? ship.id;
const acquisitionCompareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const acquisitionIdOrder = (a, b) => acquisitionCompareId(a.id, b.id);
const acquisitionPayload = ship => ship.inventory.some(m => m.type === "warhead" && m.hp > 0);
const acquisitionHullOrder = (a, b) => Number(acquisitionPayload(a)) - Number(acquisitionPayload(b)) || acquisitionIdOrder(a, b);
function currentAcquisitionEvidence(view, c) {
    const at = ctx.measurementEpoch(c);
    return c.layer === 0 && !c.suspect && !c.mergedInto && !c.supersededBy && ctx.finite(at) && at <= view.time &&
      ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time && (c.receivedAt ?? at) <= view.time &&
      (c.stateEpoch ?? c.epoch ?? at) <= view.time;
  }
function linkedSensorGroup(ship, responseOrders) {
    const directive = ship.captain?.fleetDirective;
    const linked = order => order?.syncSystem === "sensor" ||
      order?.syncSystem == null && order?.syncGroupId === "sensor-all";
    const shields = ship.inventory.filter(m => m.type === "shield" && m.hp > 0 && !m.payloadId);
    const shieldOrders = [ship.systems?.shield, directive?.systems?.shield, ...responseOrders.map(o => o.systems?.shield)];
    if (shieldOrders.some(linked) || shields.some(m => [m.mission, directive?.moduleMissions?.[m.id],
      ...responseOrders.map(o => o.moduleMissions?.[m.id])].some(linked))) return true;
    // A temporary shield writer can hide the standing link until its fields restore.
    return ["strategy", "syncSystem", "syncGroupId"].some(field =>
      [ship.systemOwners?.shield?.[field], ...shields.map(m => m.missionOwners?.[field])]
        .some(owner => owner && owner.kind !== "commander"));
  }
function sensorWriters(ship, modules) {
    const standing = ship.captain?.fleetDirective;
    const programs = [ship.captain?.program, standing?.program].filter(Boolean);
    if (standing?.systems?.sensor?.groups != null || standing?.systems?.sensor?.schedule != null ||
        programs.some(({ authority }) => deps.Commands.permits(authority, "system", "sensor") ||
          deps.Commands.permits(authority, "module", "sensor"))) return;
    const fields = ["mode", "targetId", "active", "heading", "width", "schedule", "focusWidth", "policy", "groups"];
    if (modules.some(m => fields.some(field => deps.Commands.moduleOwner(ship, m, field)?.kind !== "commander"))) return;
    const responses = programs.flatMap(p => p.responses || []);
    const responseOrders = [...responses.flatMap(r => [r.orders, r.revert?.orders]),
      ...programs.flatMap(p => (p.watch?.options || []).map(o => o.change))].filter(Boolean);
    const ids = new Set(modules.map(m => m.id));
    if (responses.some(r => [...deps.Commands.responseScope(r, ship)].some(([field, { moduleIds }]) =>
      field.startsWith("sensor.") && [...moduleIds].some(id => ids.has(id)))) ||
      responseOrders.some(o => o.systems?.sensor || Object.keys(o.moduleMissions || {}).some(id => ids.has(id)))) return;
    return { responseOrders, programs };
  }
function sensorShieldCoupling(ship, { responseOrders, programs }) {
    return linkedSensorGroup(ship, responseOrders) || programs.some(({ authority, doctrines }) => doctrines?.length &&
      (deps.Commands.permits(authority, "system", "shield") || deps.Commands.permits(authority, "module", "shield")));
  }
function editableAutoSensor(ship, canEdit) {
    const sensor = ship.systems?.sensor;
    if (!canEdit(ship) || sensor?.mode !== "auto" || sensor.active !== true || sensor.groups != null ||
        sensor.schedule != null || sensor.targetId != null) return;
    const modules = ship.inventory.filter(m => m.type === "sensor" && !m.payloadId);
    const live = modules.filter(m => m.hp > 0).sort(acquisitionIdOrder), partition = live.length > 1;
    if (!live.length || partition && acquisitionPayload(ship)) return;
    const writers = sensorWriters(ship, partition ? modules : live);
    if (!writers) return;
    if (!partition) return { sensor };
    if (sensorShieldCoupling(ship, writers)) return;
    const implicit = ship.effectiveSensors?.find(g => g.id === "sensor-all");
    if (!implicit) return;
    return { sensor, moduleId: live[0].id, remainder: {
      ...ctx.pick(implicit, ["id", "name", "mode", "heading", "width", "targetId", "active", "schedule"]),
      policy: implicit.policy ?? "coverage", focusWidth: implicit.focusWidth ?? Math.min(implicit.width, deps.Parameters.targeterWidth),
      // Explicit groups must cover installed sensors, including ablated ones.
      moduleIds: modules.filter(m => m !== live[0]).sort(acquisitionIdOrder).map(m => m.id),
    } };
  }
function fixedRefreshAperture(ship, canEdit, topologyChanges) {
    const sensor = ship.systems?.sensor;
    if (sensor?.mode !== "fixed") return;
    if (topologyChanges || !canEdit(ship)) return { reason: "Fixed sensor has draft/topology conflicts or is not editable." };
    if (acquisitionPayload(ship) || sensor.active !== true || sensor.groups != null || sensor.schedule != null ||
        sensor.targetId != null || sensor.targetIds != null)
      return { reason: "Fixed cue needs active, unscheduled support with one implicit sensor group and no existing cue." };
    const modules = ship.inventory.filter(m => m.type === "sensor"), groups = ship.effectiveSensors;
    const group = groups?.[0], ids = new Set(group?.moduleIds);
    if (groups?.length !== 1 || group.id !== "sensor-all" || ids.size !== modules.length ||
        modules.some(m => m.payloadId || m.hp <= 0 || !ids.has(m.id)) ||
        group.schedule != null || group.targetId != null ||
        !["mode", "active", "heading", "width"].every(field => group[field] === sensor[field]))
      return { reason: "Installed live sensors do not match one implicit fixed aperture." };
    const writers = sensorWriters(ship, modules);
    if (!writers || sensorShieldCoupling(ship, writers))
      return { reason: "Fixed sensor has a competing order writer or shield link." };
    return { sensor, ids };
  }
function fixedRefreshCue(view, ship, aperture, contact, receiver, localEvidence) {
    if (aperture.reason) return { reason: aperture.reason };
    const { sensor, ids } = aperture, measuredAt = localEvidence.measuredAt;
    const measurement = contact.measurement;
    const originIds = measurement?.sensorModuleIds;
    if (contact.crossFix || !ctx.finite(measuredAt) || measurement?.epoch !== measuredAt || ctx.measurementEpoch(contact) !== measuredAt ||
        receiver?.kind !== "track" || !currentAcquisitionEvidence(view, receiver) ||
        receiver.measurement?.epoch !== measuredAt || receiver.measurement.observationId !== measurement.observationId ||
        !measurement.observationId || measurement.originReceiverId !== ship.id ||
        !Array.isArray(originIds) || originIds.length !== ids.size || new Set(originIds).size !== ids.size ||
        !originIds.every(id => ids.has(id)))
      return { reason: "The held fix is not attributed to this fixed aperture's sensor set." };
    if (view.time - measuredAt > acquisitionFreshSeconds) return { reason: "The fixed aperture's held fix is no longer fresh." };
    const direction = cueDirection(view, ship, contact);
    if (!ctx.finite(sensor.heading) || !(sensor.width > 0 && sensor.width < 2 * Math.PI) || !(direction?.rangeKm > 0) ||
        !ctx.finite(direction.sigma) || direction.sigma < 0 ||
        !apertureCoverage([{ status: "active", heading: sensor.heading, width: sensor.width }], direction).covering.length)
      return { reason: "Current fixed aperture cannot be shown to contain the held fix at 3σ." };
    return { fixedTrack: true, settings: { mode: "track", targetId: contact.id } };
  }
function acquisitionCue(aperture, contact, direction) {
    if (!ctx.finite(direction?.sigma) || direction.sigma < 0) return;
    const { sensor, moduleId, remainder } = aperture;
    const width = Math.max(Math.PI / 4, 2 * direction.sigma, sensor.focusWidth ?? 0);
    if (!(width < Math.min(sensor.width ?? 2 * Math.PI, 2 * Math.PI))) return;
    const cue = { mode: "track", targetId: contact.id, active: true, width };
    return moduleId ? { moduleId, settings: { groups: [remainder, {
      ...cue, id: "missile-cue", name: "Missile acquisition", moduleIds: [moduleId],
      heading: remainder.heading, policy: "precision", focusWidth: Math.min(remainder.focusWidth, width),
    }] } } : { settings: cue };
  }
function localAcquisitionContact(ship, id) {
    const intel = ship.receivedIntel, contact = intel?.contacts?.[id];
    return contact && contact.id === id && Object.hasOwn(intel.contacts, id) &&
      !Object.hasOwn(intel.contactAliases || {}, id) ? contact : null;
  }
function bearingAcquisition(view, helpers, canEdit) {
    const sensorHulls = helpers.filter(ship => ctx.operational(ship, "sensor")).sort(acquisitionHullOrder);
    const bearings = new Map(sensorHulls.map(ship => [acquisitionPicture(ship), []]));
    if (!bearings.size) return null;
    // Walk delivered evidence once, rather than project every helper's apertures and fire gates.
    for (const c of view.contacts) {
      const rows = bearings.get(c.ownerId ?? c.receiverId), at = ctx.measurementEpoch(c);
      if (!rows || c.kind !== "bearing" || !currentAcquisitionEvidence(view, c) || view.time - at > acquisitionFreshSeconds) continue;
      rows.push(c);
    }
    for (const rows of bearings.values()) rows.sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a) || acquisitionIdOrder(a, b));
    let inspection = null;
    for (const ship of sensorHulls) {
      const aperture = editableAutoSensor(ship, canEdit);
      for (const row of bearings.get(acquisitionPicture(ship))) {
        const c = localAcquisitionContact(ship, row.id);
        if (c?.kind !== "bearing" || !currentAcquisitionEvidence(view, c) || view.time - ctx.measurementEpoch(c) > acquisitionFreshSeconds) continue;
        const direction = contactDirection(view, ship, c);
        if (!direction) continue;
        const recipient = { shipId: ship.id, contactId: c.id };
        inspection ??= recipient;
        if (!aperture) break;
        const cue = ctx.finite(c.bearing) && acquisitionCue(aperture, c, direction);
        if (cue) return { ...recipient, ...cue };
      }
    }
    return inspection;
  }
function strikeRefreshAcquisition(view, refreshSlots, canEdit, topologyChanges) {
    const receivers = new Map(view.own.filter(s => s.alive && s.layer === 0).map(s => [s.id, s]));
    const sensors = [...receivers.values()].filter(ship => ctx.operational(ship, "sensor")).sort(acquisitionHullOrder);
    const slots = [...refreshSlots].sort((a, b) => acquisitionCompareId(a.shipId, b.shipId));
    const solved = new Set(slots.filter(slot => slot.flight && !slot.issue && !slot.validationIssue).map(slot => slot.shipId));
    // Prefer solved routes within each advice tier; an exact edit still outranks inspection.
    const prefer = (candidate, missileShipId) => !candidate || solved.has(missileShipId) && !solved.has(candidate.missileShipId);
    const report = candidate => {
      const { shipId, contactId, noSamePictureSensor } = candidate;
      const ship = receivers.get(shipId), contact = contactId && localAcquisitionContact(ship, contactId);
      const measurement = contact?.measurement, provenance = contact?.provenance;
      const observedAt = contact?.measurementEpoch ?? measurement?.epoch ?? provenance?.observedAt;
      const producerId = ctx.finite(observedAt) ?
        (measurement?.epoch === observedAt ? measurement.originReceiverId : null) ??
        (provenance?.observedAt === observedAt ? provenance.originId : null) ?? null : null;
      const apertures = noSamePictureSensor ? [] : sensorApertures(view, ship);
      const aperture = apertures.find(a => a.status === "active" && contactId && a.cue === contactId) ??
        apertures.find(a => a.status === "active") ?? apertures[0];
      return { ...candidate, evidenceNow: {
        measurementAgeSeconds: contact ? ctx.contactAge(view, contact) : null,
        measurement: { producerId, observedAt: ctx.finite(observedAt) ? observedAt : null },
        ...(aperture ? { configuredAperture: ctx.pick(aperture, ["mode", "status", "cue"]) } : {}),
      } };
    };
    let acquisition, aperture, compatible;
    for (const ship of sensors) {
      const editable = editableAutoSensor(ship, canEdit);
      const fixed = fixedRefreshAperture(ship, canEdit, topologyChanges);
      for (const { shipId, localEvidence } of slots) {
        const receiver = receivers.get(shipId);
        if (!receiver || acquisitionPicture(ship) !== acquisitionPicture(receiver)) continue;
        if (prefer(aperture, shipId)) aperture = { shipId: ship.id, missileShipId: shipId };
        if (localEvidence?.status !== "qualified") continue;
        const contact = localAcquisitionContact(ship, localEvidence.contactId);
        if (contact?.kind !== "track" || !currentAcquisitionEvidence(view, contact)) continue;
        const recipient = { shipId: ship.id, contactId: contact.id, missileShipId: shipId };
        const fixedCue = fixed && fixedRefreshCue(view, ship, fixed, contact,
          localAcquisitionContact(receiver, localEvidence.contactId), localEvidence);
        if (prefer(acquisition, shipId)) acquisition = fixedCue?.reason ? { ...recipient, reason: fixedCue.reason } : recipient;
        if (!prefer(compatible, shipId) || ctx.contactAge(view, contact) > acquisitionFreshSeconds) continue;
        const direction = editable && cueDirection(view, ship, contact);
        const cue = fixedCue?.settings ? fixedCue : direction?.rangeKm > 0 && acquisitionCue(editable, contact, direction);
        if (!cue) continue;
        compatible = { ...recipient, ...cue };
        if (!solved.size || solved.has(shipId)) return report(compatible);
      }
    }
    const fallback = solved.values().next().value ?? slots[0].shipId;
    return report(compatible ?? acquisition ?? aperture ?? { shipId: fallback, missileShipId: fallback, noSamePictureSensor: true });
  }
function patternOccupiedHulls(source, command) {
    const occupied = new Set((source.strikePlans || []).flatMap(plan => plan.slots
      .filter(slot => !["aborted", "ended"].includes(slot.status)).map(slot => slot.shipId)));
    for (const op of command?.reconfigure || []) { occupied.add(op.shipId); occupied.add(op.targetId); }
    for (const formation of source.patternInstances || []) {
      if (formation.leadId) occupied.add(formation.leadId);
      for (const slot of formation.slots || []) if (slot.shipId) occupied.add(slot.shipId);
    }
    return occupied;
  }
function strikeTerminalRefresh(observation, command, slots, allowEdit = true) {
    const refreshSlots = [], expiredBy = new Map();
    for (const slot of slots) {
      const { gate, localEvidence, terminalForecast: terminal } = slot;
      const { cvPass, armingGate } = terminal?.qualification ?? {};
      if (cvPass?.status === "sigma-exceeds-effect-radius" && gate && ctx.finite(terminal.startedAt))
        refreshSlots.push(slot);
      else if (!["sigma-exceeds-effect-radius", "sigma-within-effect-radius", "uncertainty-unavailable"].includes(cvPass?.status) &&
          ctx.finite(gate?.at) && ctx.finite(terminal?.startedAt) && ctx.finite(armingGate?.maxAgeSeconds) &&
          localEvidence?.status === "qualified" && ctx.finite(localEvidence.measuredAt)) {
        const over = terminal.startedAt - localEvidence.measuredAt - armingGate.maxAgeSeconds;
        if (over > 0) {
          expiredBy.set(slot.shipId, over);
          refreshSlots.push(slot);
        }
      }
    }
    if (!refreshSlots.length) return { expiredBy };
    const protectedHulls = patternOccupiedHulls(observation, command);
    for (const { shipId } of slots) protectedHulls.add(shipId);
    for (const row of command.groups || []) for (const id of row.shipIds) protectedHulls.add(id);
    for (const id of [...(command.continue || []), ...deps.Commands.holdIds(command)]) protectedHulls.add(id);
    const acquisition = strikeRefreshAcquisition(ctx.commander(observation), refreshSlots,
      ship => allowEdit && ship.editable !== false && !protectedHulls.has(ship.id), !!command.reconfigure?.length);
    return { expiredBy, acquisition };
  }
function acquisitionRecovery(view, ship, target = null) {
    const live = view.own.filter(s => s.alive !== false && (s.layer ?? 0) === (ship.layer ?? 0));
    const sensorHulls = live.filter(s => ctx.operational(s, "sensor")).sort((a, b) =>
      Number(b.id === ship.id) - Number(a.id === ship.id) || a.id.localeCompare(b.id));
    const actions = [];
    for (const helper of sensorHulls) {
      const contacts = engagementContacts(view, helper).filter(c => ["bearing", "track"].includes(c.kind) &&
        (c.layer ?? 0) === (helper.layer ?? 0) && (ctx.contactAge(view, c) ?? Infinity) <= acquisitionFreshSeconds);
      const resolved = target && ctx.canonicalContact(view, target.id, helper.id);
      const local = resolved && (ctx.contactAge(view, resolved) ?? Infinity) <= acquisitionFreshSeconds ? resolved :
        contacts.sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a))[0];
      if (!local) continue;
      const apertures = sensorApertures(view, helper);
      const aperture = apertures.find(a => a.mode === "track" && a.cue && ctx.canonicalContact(view, a.cue, helper.id)?.id === local.id) ||
        apertures.find(a => a.mode === "auto") || apertures.find(a => ["off", "passive-only"].includes(a.status)) || apertures[0];
      const module = helper.inventory.find(m => m.id === aperture?.moduleId);
      if (!module) continue;
      const direction = contactDirection(view, helper, local);
      const group = helper.systems?.sensor?.groups?.find(g => g.moduleIds?.includes(module.id));
      const settings = deps.Commands.moduleSettings(helper, module);
      const width = Math.min(2 * Math.PI, Math.max(Math.PI / 4, 2 * (direction?.sigma ?? 0)));
      actions.push({ action: "active-cue", shipId: helper.id, moduleId: module.id, ...(group ? { groupId: group.id } : {}),
        targetId: local.id, edit: group ? "systems.sensor.groups (retain all groups)" : "systems.sensor",
        fields: { mode: "track", targetId: local.id, active: true, width,
          ...(ctx.finite(settings.focusWidth) ? { focusWidth: Math.min(settings.focusWidth, width) } : {}),
          ...(settings.schedule?.duty === 0 ? { schedule: { ...settings.schedule, duty: 1 } } : {}) },
        qualification: `Conditional reach/coverage; ${helper.id === ship.id ? "this receiver still needs range" :
          `await a ranged relay delivered to ${ship.id}; the helper's local ID is not a new alias`}.` });
      break;
    }
    const liveCount = (s, type) => s.inventory.filter(m => m.hp > 0 && !m.payloadId && !m.burnt && m.type === type).length;
    const mobile = sensorHulls.filter(s => liveCount(s, "drive") > 0);
    if (mobile.length >= 2)
      actions.push({ action: "cross-fix-baseline", shipIds: mobile.slice(0, 2).map(s => s.id),
        qualification: "Move off-axis; fresh separated rays still need association and useful intersection geometry. Extra bearings alone do not supply range." });
    else if (view.scope === "commander" && mobile.some(s => liveCount(s, "sensor") > 1 && liveCount(s, "drive") > 1)) {
      const helper = mobile.find(s => liveCount(s, "sensor") > 1 && liveCount(s, "drive") > 1);
        actions.push({ action: "detach-sensor-and-drive", shipId: helper.id,
          qualification: "Separate then move off-axis; cross-fix still needs fresh associated rays and useful geometry." });
    }
    return actions.length ? actions : [{ action: sensorHulls.length ? "acquire-bearing" : "no-operational-sensor",
      qualification: sensorHulls.length ? `Point a surviving sensor on ${sensorHulls[0].id}; no fresh local cue is delivered.` :
        "No active-cue or sensor-detach recovery remains. A qualified ranged relay is required; designation and extra bearings are not range." }];
  }
function acquisitionGate(view, ship, intents, contact, locals) {
    const gates = intents.filter(i => i.mode !== "track" || (i.targetIds || [i.targetId]).some(id =>
      ctx.matchesContact(contact, ctx.canonicalContact(view, id, ship.id)?.id ?? id)))
      .map(i => {
        const batteries = contact.fireControl?.batteries?.filter(b => b.moduleIds.some(id => i.moduleIds.includes(id)));
        const battery = batteries?.find(b => b.eligible) || batteries?.[0];
        const engaged = locals.get(battery?.engagedContactId);
        return engagementForecast(view, ship, i, engaged ? { ...engaged, fireControl: contact.fireControl } : contact);
      });
    return gates.find(g => g.status === "eligible") || gates.find(g => g.reasons.includes("hit-probability-floor")) ||
      gates[0] || { at: view.time, status: "unresolved", reasons: ["not-in-priority-list"] };
  }
function rangingDiagnosis(view, ship, contact) {
    const law = view.rules.sensing;
    if (!law) return null;
    const candidates = activeEchoBeams(view, ship);
    const best = candidates[0], direction = contact && cueDirection(view, ship, contact);
    const channel = ctx.measurementChannel(contact);
    const echoSNR = channel === "targeter" && ctx.finite(contact?.measuredSNR) ? contact.measuredSNR : null;
    const bands = Object.entries(contact?.bands || {}).filter(([, b]) => ctx.finite(b?.snr) && ctx.finite(b.epoch) && b.epoch <= view.time)
      .sort((a, b) => b[1].snr - a[1].snr);
    const reference = best ? { rangeKm: ctx.r1(best.reach), assumedLiveTargetModules: 8, noise: "thermal-only",
      snrAtDeliveredNominalRange: direction?.rangeKm > 0 ? ctx.rounded(best.coefficient / direction.rangeKm ** 4) : null } : null;
    const noise = receiverNoiseDiagnostic(view, ship);
    const jammed = noise ? jammedEchoReference(view, ship, noise.noiseMultiple, contact) : null;
    return { limitingQuantity: "coded-round-trip-echo-SNR", threshold: law.minSNR ?? null,
      ...(noise ? { receiverNoise: ctx.pick(noise, ["status", "noiseMultiple", "ceilingMultiple", "observedAt", "ageSeconds", "rangedLaserSolution"]),
        noiseDetails: noise.inspect, ...(jammed ? { jammedReference: jammed } : {}) } : {}),
      actualEchoSNR: echoSNR, reason: echoSNR === null ?
        "A missing return has no delivered echo-power measurement; its actual SNR and cause remain unknown." :
        "Delivered targeter SNR describes the original coded return, not current echo strength.",
      delivered: contact ? { channel, signalSNR: ctx.finite(contact.measuredSNR) ? contact.measuredSNR : null,
        observedAt: ctx.measurementEpoch(contact), ageSeconds: ctx.contactAge(view, contact),
        strongestSpectralBand: bands.length ? { kind: bands[0][0], snr: bands[0][1].snr,
          observedAt: bands[0][1].epoch, ageSeconds: view.time - bands[0][1].epoch } : null } : null,
      reference,
      recovery: noise ? noise.recovery : !best ? "Enable an own active aperture or obtain a qualified delivered cross-fix." :
        `Close toward the conditional ${ctx.r1(best.reach)}km reference echo envelope` +
        (best.gain < (law.maxGain ?? 8) * (1 - 1e-9) ? "; cue a beam toward the fresh bearing for more gain" : "; receive/transmit gain is already capped") +
        "; or obtain a fresh off-angle cross-fix. More spectral brightness or designation does not supply range.",
      basis: "Public v18 echo law, own live aperture/duty and an eight-module reflector, no jam or occlusion. Not actual target hardware, range or guaranteed detection; echo falls as 1/R^4." };
  }
function acquisitionLine(view, ship) {
    const intents = ctx.laserIntents(ship).filter(i => i.enabled !== false);
    if (!intents.length) return null;
    const contacts = receiverFireTargets(view, ship, intents, { requireStanding: true });
    const locals = new Map(engagementContacts(view, ship).map(c => [c.id, c]));
    const cap = Math.max(...intents.map(i => i.firePolicy === "eliminate" ? i.maxEvidenceAge ?? Infinity : Math.min(i.maxEvidenceAge ?? Infinity, 8)));
    const current = contacts.filter(c => (ctx.contactAge(view, c) ?? Infinity) <= cap);
    const ranged = current.filter(c => c.kind === "track" && [c.x, c.y].every(ctx.finite));
    const freshBearings = contacts.filter(c => c.kind === "bearing" && (ctx.contactAge(view, c) ?? Infinity) <= acquisitionFreshSeconds);
    const gates = contacts.map(c => acquisitionGate(view, ship, intents, c, locals));
    const ready = gates.some(g => g.status === "eligible");
    const requestedIds = intents.filter(i => i.mode === "track").flatMap(i => i.targetIds || [i.targetId]).filter(Boolean);
    const missing = ready ? null : !ranged.length ? contacts.some(c => c.kind === "track") ? "stale-range" :
      freshBearings.length ? "no-range" : contacts.length ? "stale-bearing" : requestedIds.length ? "target-not-delivered" : "no-bearing" :
      gates.some(g => g.reasons.includes("hit-probability-floor")) ? "precision-below-fire-threshold" : null;
    const report = ship.fireControl || view.source.turnReport?.ships?.[ship.id]?.fireControl;
    const window = [report?.startTime ?? null, report?.endTime ?? null];
    const noFireWindow = report?.pulsesEmitted === 0 && window.every(ctx.finite) && window[1] === view.time && window[1] - window[0] >= 10;
    const oldestBearingAge = freshBearings.length ? Math.max(...freshBearings.map(c => ctx.contactAge(view, c))) : null;
    const evidence = missing === "precision-below-fire-threshold" ?
      contacts[gates.findIndex(g => g.reasons.includes("hit-probability-floor"))] : freshBearings[0] || ranged[0] || contacts[0];
    const measurementAt = evidence ? ctx.measurementEpoch(evidence) : null;
    const evidenceScope = fireEvidence(view, ship, evidence).source === "relayed" ? "relayed" : "own-local";
    const actions = missing === "target-not-delivered" ? [{ action: "resolve-target-address",
      inspect: { kind: "contact", facet: "lookup", id: requestedIds[0], shipId: ship.id },
      qualification: "Resolve a delivered address or explicitly retarget; designation does not supply range." }] :
      missing ? acquisitionRecovery(view, ship, evidence) : [];
    const ranging = missing && rangingDiagnosis(view, ship, evidence);
    const measured = ctx.eventTimeLabel(view, measurementAt), noise = ranging?.receiverNoise;
    return { shipId: ship.id, missingMeasurement: missing, status: ready ? "eligible" : missing ? "acquisition-blocked" : "inspect-fire-gate",
      evidenceScope, measurementAt,
      ...(missing === "no-bearing" ? { noDeliveredContacts: locals.size === 0 && !requestedIds.length } : {}),
      ...(ranging ? { ranging } : {}),
      actions, oldestRetainedBearingAgeSeconds: ctx.r1(oldestBearingAge),
      sustained: !!missing && (noFireWindow || oldestBearingAge >= 10),
      pulsesLastWindow: ctx.finite(report?.pulsesEmitted) ? report.pulsesEmitted : null, window,
      line: `${ship.id}: ${missing || (ready ? "eligible" : "fire gate unassessed/blocked")}` +
        (measured ? `; measurement at ${measured}` : "") +
        (noise ? `; ${noise.status} (${noise.noiseMultiple}× thermal)` : ""),
      inspect: { kind: "contact", facet: "apertures", shipId: ship.id } };
  }
function acquisitionWarning(view) {
    if (view.scope !== "commander" || view.source.phase !== "planning") return null;
    let receivedFire;
    const lines = view.own.filter(s => s.alive !== false).flatMap(s => {
      if (ctx.holdStatus(view, s, s.flight?.startedAt)?.purpose) return [];
      const row = acquisitionLine(view, s);
      if (!row) return [];
      let receivedAt = null;
      if (!ctx.finite(row.measurementAt)) {
        const since = view.source.turnReport?.startTime ?? row.window[0] ?? view.time - 10;
        const inWindow = at => at > since && at <= view.time;
        receivedFire ??= ctx.eventRecords(view).map(r => r.event).filter(e => e.type === "combat-light-received");
        const epochs = [...(s.incomingBeams?.groups || []).map(g => g.lastAt),
          ...receivedFire.filter(e => e.shipId === s.id).map(e => e.at ?? e.time)].filter(inWindow);
        if (epochs.length) receivedAt = Math.max(...epochs);
      }
      if (row.missingMeasurement === "no-bearing" && row.noDeliveredContacts ? receivedAt === null : !row.sustained) return [];
      const apertures = sensorApertures(view, s);
      const sensorOff = apertures.length ? apertures.every(a => a.mode === "off") : s.systems?.sensor?.mode === "off";
      const observed = ctx.eventTimeLabel(view, receivedAt ?? row.window[1]);
      return sensorOff ? [] : [{ ...row, line: row.line + (!ctx.finite(row.measurementAt) && observed ?
        `; ${receivedAt !== null ? "received fire at" : "window ended at"} ${observed}` : "") }];
    });
    if (!lines.length) return null;
    const first = lines[0];
    return { code: "ACQUISITION_BLOCKED", blocking: false, count: lines.length,
      evidenceScope: first.evidenceScope,
      ...(lines.some(row => row.evidenceScope !== first.evidenceScope) ? { evidenceScopes: Object.fromEntries(
        lines.slice(0, 8).map(row => [row.shipId, row.evidenceScope])) } : {}),
      shipIds: lines.slice(0, 8).map(row => row.shipId),
      message: lines.slice(0, 4).map(row => row.line).join("\n"),
      ...(lines.length > 4 ? { omittedLines: lines.length - 4 } : {}),
      correctiveCall: { tool: "inspect", arguments: first.inspect },
      [ctx.reviewSubjects]: lines.map(row => `${row.shipId}:${row.missingMeasurement}:${row.evidenceScope}:${row.ranging?.receiverNoise?.status ?? ""}`) };
  }
function apertureMatrix(view, receiverId = null, targetId = null) {
    if (receiverId && !view.own.some(s => s.id === receiverId)) throw ctx.error("shipId", "Choose an own receiver ID.", view.own.map(s => s.id));
    const fleetIds = new Map();
    if (view.scope === "commander") for (const group of ctx.fleetPicture(view).rows)
      for (const contact of group.members) fleetIds.set(contact, group.id);
    return view.own.filter(s => s.alive !== false && (!receiverId || s.id === receiverId)).flatMap(ship => {
      const line = acquisitionLine(view, ship), apertures = sensorApertures(view, ship);
      if (!line && !apertures.length) return [];
      const contacts = engagementContacts(view, ship).filter(c => (c.layer ?? 0) === (ship.layer ?? 0))
        .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a));
      const fresh = contacts.find(c => !deps.Targeting.expired(c, view.time));
      const intents = ctx.laserIntents(ship).filter(i => i.enabled !== false);
      const locals = new Map(contacts.map(c => [c.id, c]));
      const weaponContacts = receiverFireTargets(view, ship, intents, { requireStanding: true }).map(contact =>
        ({ contact, gate: acquisitionGate(view, ship, intents, contact, locals) }));
      const selected = weaponContacts.find(row => row.gate.status === "eligible") || weaponContacts.find(row =>
        row.contact.kind === "track" && (ctx.contactAge(view, row.contact) ?? Infinity) <= acquisitionFreshSeconds) || weaponContacts[0];
      const gateContact = selected?.contact, gate = selected?.gate;
      const evidence = c => c ? { localId: c.id, fleetId: fleetIds.get(c) ?? null, aliases: (c.aliases || []).slice(0, 2),
        omittedAliases: Math.max(0, (c.aliases?.length || 0) - 2), kind: c.kind, ...fireEvidence(view, ship, c),
        ...(c.positionSigma !== undefined ? { positionSigmaKm: c.positionSigma } : {}) } : null;
      return (apertures.length ? apertures : [null]).flatMap(aperture => {
        const cue = aperture?.cue && ctx.canonicalContact(view, aperture.cue, ship.id);
        const requested = targetId && ctx.canonicalContact(view, targetId, ship.id);
        if (targetId && !(aperture?.cue === targetId || cue && (ctx.matchesContact(cue, targetId) || cue.id === requested?.id) ||
            fresh && (ctx.matchesContact(fresh, targetId) || fresh.id === requested?.id))) return [];
        const module = aperture && ship.inventory.find(m => m.id === aperture.moduleId);
        const own = module && contacts.find(c => (c.sensorSourceId ?? c.sourceId ?? c.origin?.observerId) === ship.id &&
          ((c.measurement?.sensorModuleIds ?? c.sensorModuleIds)?.includes(module.id) || c.exposureId?.startsWith(`${module.id}:`)));
        const writer = module && sensorWriter(ship, module);
        return [{ shipId: ship.id, moduleId: module?.id ?? null,
          cue: aperture ? { targetId: aperture.cue ?? null, mode: aperture.mode, widthRad: aperture.width, activity: aperture.status,
            selection: aperture.authoredCue ? "authored" : aperture.mode === "auto" ? "automatic-acquisition-projection" : "authored",
            ...ctx.pick(aperture, ["cueStatus", "effectiveWriter"]),
            localId: cue?.id ?? null } : null,
          writer: writer || null, ownMeasurement: evidence(own),
          ownCueMeasurement: cue && module ? evidence(contacts.find(c => ctx.matchesContact(c, cue.id) &&
            (c.sensorSourceId ?? c.sourceId ?? c.origin?.observerId) === ship.id &&
            ((c.measurement?.sensorModuleIds ?? c.sensorModuleIds)?.includes(module.id) || c.exposureId?.startsWith(`${module.id}:`)))) : null,
          freshestDelivered: evidence(fresh),
          deliveredAssociation: !fresh ? "none" : cue && ctx.matchesContact(fresh, cue.id) ? "cue-address" : "other-hypothesis",
          fireGate: { at: view.time, addressedLocalId: gateContact?.id ?? null,
            localId: gate?.engagedLocalId ?? gateContact?.id ?? null, status: gate?.status ?? "unavailable",
            firstGate: gate?.status === "eligible" ? null : gate?.reasons?.[0] ??
              (gateContact?.kind === "bearing" ? "ranged-track-required" : null) },
          ...(line ? { acquisition: ctx.pick(line, ["missingMeasurement", "status", "actions", "sustained", "pulsesLastWindow", "window"]) } : {}),
          detail: { kind: "contact", id: requested?.id ?? cue?.id ?? fresh?.id, shipId: ship.id, facet: "acquisition" } }];
      });
    });
  }
function contactAcquisition(view, receiverId, targetId) {
    if (!targetId) throw ctx.error("id", "Choose a delivered contact ID for per-aperture acquisition.", ["inspect contact"]);
    return view.own.filter(s => s.alive !== false && (!receiverId || s.id === receiverId)).flatMap(ship => {
      const contact = ctx.canonicalContact(view, targetId, ship.id);
      if (!contact) return [];
      const direction = contactDirection(view, ship, contact), law = view.rules.sensing || {};
      const received = [...view.contacts.filter(c => ctx.receiverHoldsContact(view, ship, c)),
        ...Object.values(ship.receivedIntel?.contacts || {})].filter(c =>
        (c.measurement?.originReceiverId ?? c.sensorSourceId ?? c.measurement?.sourceId ?? c.sourceId ?? c.origin?.observerId) === ship.id &&
        ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= view.time &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= view.time);
      const beams = activeEchoBeams(view, ship);
      return sensorApertures(view, ship).map(aperture => {
        const fromModule = c => (c.measurement?.sensorModuleIds ?? c.sensorModuleIds)?.includes(aperture.moduleId) ||
          c.exposureId?.startsWith(`${aperture.moduleId}:`);
        const echoes = received.filter(c => ctx.measurementChannel(c) === "targeter" && fromModule(c) &&
          (ctx.matchesContact(c, contact.id) || ctx.matchesContact(contact, c.id)))
          .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a));
        const echo = echoes[0], floors = ownNoiseReports(view, ship).filter(fromModule)
          .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a));
        const floor = floors[0], noise = floor?.measuredNoise ?? null;
        const offset = direction && ctx.finite(aperture.heading) ? Math.abs(Math.atan2(
          Math.sin(direction.bearing - aperture.heading), Math.cos(direction.bearing - aperture.heading))) : null;
        const inBeam = !direction ? null : aperture.width >= 2 * Math.PI - 1e-9 ? true :
          offset === null ? null : offset <= aperture.width / 2;
        const contains = direction && apertureCoverage([{ ...aperture, status: "active" }], direction).covering.length > 0;
        const beam = beams.find(b => b.moduleId === aperture.moduleId);
        const assumedNoise = noise ?? 1, burnThrough = beam ? beam.reach / assumedNoise ** .25 : null;
        const range = direction?.rangeKm ?? null, sigma = direction?.sigmaKm ?? null;
        const echoSNR = ctx.finite(echo?.measuredSNR) ? echo.measuredSNR : null;
        const expected = beam && range > 0 ? beam.coefficient / (range ** 4 * assumedNoise) : null;
        const module = ship.inventory.find(m => m.id === aperture.moduleId);
        const duty = deps.Commands.moduleSettings(ship, module).schedule?.duty ?? law.targeterDuty ?? .85;
        const blocker = aperture.status !== "active" ? "active-ranging-disabled-or-unavailable" :
          duty === 0 ? "duty-closed" : inBeam === false ? "delivered-estimate-outside-beam" :
          direction?.sigma !== null && direction && !contains ? "uncertainty-not-contained" :
          echoSNR !== null && ctx.contactAge(view, echo) <= acquisitionFreshSeconds && echoSNR < law.minSNR ?
            "last-measured-echo-below-threshold" :
          expected !== null && expected < law.minSNR ? "assumed-reflector-below-echo-threshold" :
          noise >= 1 + viewJamCeiling(view) ? "last-own-noise-at-jam-ceiling" :
          !echo ? "no-delivered-own-echo-measurement" : "current-echo-cause-unresolved";
        const actions = [];
        if (aperture.status === "active" && inBeam === false)
          actions.push({ action: "re-cue-current-delivered-estimate",
            correctiveCall: { tool: "draft_edit", snapshotId: ctx.snapshot(view), shipId: ship.id,
              patch: { sensorCue: { moduleId: aperture.moduleId, targetId: contact.id } } } });
        if (ctx.operational(ship, "drive")) actions.push({ action: "change-geometry-or-close", shipId: ship.id,
          conditionalBurnThroughKm: burnThrough });
        if (view.own.some(s => s.id !== ship.id && s.alive !== false && ctx.operational(s, "sensor") && ctx.operational(s, "drive")))
          actions.push({ action: "off-axis-probe", meaning: "Use its delivered address or bearing; a fresh cross-fix/relay is still required." });
        const friendlyJam = view.own.filter(s => s.alive !== false && (s.inventory || []).some(m =>
          m.type === "deceiver" && m.hp > 0 && deps.Commands.moduleSettings(s, m).effect === "jam")).map(s => s.id);
        if (friendlyJam.length) actions.push({ action: "test-with-own-jam-suspended", shipIds: friendlyJam.slice(0, 3),
          meaning: "Own jam is active; its contribution to this measured floor is not attributed.",
          correctiveCall: { tool: "draft_edit", snapshotId: ctx.snapshot(view), shipId: friendlyJam[0],
            patch: { systems: { deceiver: { effect: "none", groups: [] } } } } });
        return { shipId: ship.id, contactId: contact.id, moduleId: aperture.moduleId,
          observedAt: ctx.measurementEpoch(contact), ageSeconds: ctx.contactAge(view, contact),
          beam: { active: aperture.status, cue: aperture.cue ?? null, inBeam, uncertaintyContained: direction?.sigma == null ? null : !!contains,
            offsetRad: offset, widthRad: aperture.width, bearingParallax: contact.kind === "bearing" ? "unknown" : null },
          lastOwnActiveAttempt: { status: !echo ? "no-delivered-attempt-measurement" :
            echoSNR === null ? "echo-recorded-SNR-unavailable" : "retained-own-coded-return",
            observedAt: echo ? ctx.measurementEpoch(echo) : null, ageSeconds: echo ? ctx.contactAge(view, echo) : null,
            snr: echoSNR, threshold: law.minSNR ?? null,
            meaning: "Retained own targeter measurements only; a missing return is not a measured failed attempt. Passive/relayed SNR is not own echo SNR." },
          receiverNoise: { multiple: noise, observedAt: floor ? ctx.measurementEpoch(floor) : null,
            ageSeconds: floor ? ctx.contactAge(view, floor) : null,
            freshness: !floor ? "unmeasured-for-this-aperture" : ctx.contactAge(view, floor) > acquisitionFreshSeconds ? "stale" : "last-measured-not-live" },
          reference: { burnThroughKm: burnThrough, targetRangeKm: range,
            range3SigmaKm: range === null || sigma === null ? null : [Math.max(0, range - 3 * sigma), range + 3 * sigma],
            echoSNR: expected, threshold: law.minSNR ?? null, assumedLiveModules: 8,
            assumedCrossSection: ctx.finite(law.moduleCrossSection) ? 8 * law.moduleCrossSection : null,
            noiseMultiple: assumedNoise, noiseBasis: floor ? "last-own-aperture-floor-held-fixed" : "assumed-thermal; actual-noise-unknown",
            assumptions: "Public echo law; assumed reflector, current beam/duty, no occlusion. Not target hardware or a detection guarantee; window changes can change noise." },
          dominantBlocker: blocker, causalStatus: "Measured history and conditional geometry/model; no hidden cause attribution.",
          recovery: actions };
      });
    });
  }
function friendlyOccluder(view, ship, blocker, contactId) {
    const friend = blocker?.id ? view.own.find(s => s.id === blocker.id && s.id !== ship.id) : null;
    if (!friend || (blocker.kind && blocker.kind !== "friendly-navigation")) return null;
    const target = ctx.canonicalContact(view, contactId, ship.id), age = view.time - (target?.epoch ?? view.time);
    const tx = target?.x + (target?.vx || 0) * age, ty = target?.y + (target?.vy || 0) * age;
    const range = Math.hypot(tx - ship.x, ty - ship.y);
    const radius = ctx.finite(friend.radius) && friend.radius > 0 ? friend.radius : view.rules?.assumedTargetRadius ?? 1;
    const geometry = ctx.finite(range) && range > 0 ? (() => {
      const ux = (tx - ship.x) / range, uy = (ty - ship.y) / range;
      const along = (friend.x - ship.x) * ux + (friend.y - ship.y) * uy, offset = Math.abs((friend.x - ship.x) * uy - (friend.y - ship.y) * ux);
      return { alongKm: +along.toFixed(1), offsetKm: +offset.toFixed(2), lateralNeededKm: Math.max(1, Math.ceil(radius - offset + 1)) };
    })() : null;
    return { blockerId: friend.id, own: true, ...(geometry || {}),
      recovery: `Own hull ${friend.id} is in ${ship.id}'s line of sight to ${contactId}` +
        (geometry ? ` (${geometry.offsetKm} km off the line, ${geometry.alongKm} km downrange)` : "") +
        `. Move either hull sideways by at least ${geometry?.lateralNeededKm ?? Math.ceil(radius + 1)} km (orbit phase/altitude, formation slot offset or a short lateral burn), ` +
        "or retarget a contact with a clear line. Optional set_captain_orders preset:'clear-fire-lane' on a non-capturing hull with burn authority; active capture stays held. preview_draft lists FRIENDLY_BEAM_OBSTRUCTION with the conservative separation and laneClearance (when each lane clears)." };
  }
function fireBlocker(view, ship, contacts, standing = []) {
    if (!standing.some(s => s.enabled !== false)) return null;
    const flightTarget = ctx.active(ship).contactId;
    const explicit = [...standing.filter(s => s.enabled !== false && s.mode === "track").flatMap(s => s.targetIds || [s.targetId]),
      flightTarget].filter(Boolean).map(id => ctx.canonicalContact(view, id, ship.id)?.id ?? id);
    if (contacts.some(c => c.fireControl?.eligible === true)) return null;
    const blocked = contacts.filter(c => c.fireControl?.eligible === false && c.fireControl.reasons?.length);
    // Without an explicit target, report the hypothesis closest to firing: a line-of-fire block
    // (occluding body, own hull, own shield) before other gates, and ranged tracks before bearings.
    const closeness = c => (c.fireControl.reasons.some(r => ctx.lineOfFireReasons.has(r)) ? 4 : 0) +
      (c.fireControl.reasons.some(r => !ctx.trackEvidenceReasons.has(r)) ? 2 : 0) + (c.kind === "track" ? 1 : 0);
    const current = explicit.map(id => blocked.find(c => ctx.matchesContact(c, id))).find(Boolean) ||
      blocked.map((c, i) => [c, i]).sort((a, b) => closeness(b[0]) - closeness(a[0]) || a[1] - b[1])[0]?.[0];
    const describe = (reason, contactId, row) => ({
      "pulse-reach": row?.reach ? `${contactId} is ${Math.round(row.reach.shortfallKm)} km beyond pulse reach (${Math.round(row.reach.limitKm)} km)` :
        `${contactId} is beyond pulse reach`,
      "friendly-beam-obstruction": `own hull ${row?.blocker?.id ?? row?.friendlyObstruction?.blocker?.id ?? "?"} is in the beam path to ${contactId}`,
      "target-occluded": friendlyOccluder(view, ship, row?.blocker, contactId) ? `own hull ${row.blocker.id} blocks line of sight to ${contactId}` :
        `${row?.blocker?.name ?? row?.blocker?.id ?? "an obstacle"} blocks line of sight to ${contactId}`,
      "hit-probability-floor": `${contactId} hit probability is below the fire-policy floor (range or uncertainty too large)`,
      "own-active-shield": `own shield covers the firing bearing to ${contactId}`,
      "max-evidence-age": `${contactId} evidence is older than this hull's maxEvidenceAge`,
      "designated-track-not-delivered": `designated ${contactId} has no delivered track on this hull`,
    }[reason] || `${contactId}: ${reason}`);
    const remedy = {
      "pulse-reach": "Targets were beyond pulse reach; close range or retarget a nearer delivered track.",
      "friendly-beam-obstruction": row => (row?.friendlyObstruction?.recovery ||
        "Move an own hull laterally out of the beam path; preview_draft shows FRIENDLY_BEAM_OBSTRUCTION with the blocker, separation and laneClearance.") +
        " Optional set_captain_orders preset:'clear-fire-lane' on a non-capturing hull with burn authority; active capture stays held.",
      "target-occluded": (row, contactId) => friendlyOccluder(view, ship, row?.blocker, contactId)?.recovery ??
        `Change geometry for a clear line of sight${row?.blocker?.id ? ` past ${row.blocker.id}` : ""}; inspect the ship fire-control facet for a clear-sight recoveryForecast.`,
      "hit-probability-floor": "Close range or refresh ranged observations.",
      "own-active-shield": "Link the shield sync-open to the laser or re-face it.",
    };
    const remedyFor = (reason, row, contactId) => typeof remedy[reason] === "function" ? remedy[reason](row, contactId) : remedy[reason] || ctx.rejectionHints[reason] || null;
    if (current) {
      // Most actionable present reason leads: line of fire, then reach, other gates, evidence insufficiency last.
      const forecast = current.fireControl, [reason, ...also] = rankFireReasons(forecast.reasons);
      const row = { ...forecast, ...(forecast.blocker ? { blocker: { ...forecast.blocker,
        name: view.bodies.find(b => b.id === forecast.blocker.id)?.name || forecast.blocker.id } } : {}) };
      const rangeless = ctx.trackEvidenceReasons.has(reason) && current.kind === "bearing" ? bearingRangeDiagnosis(view, current) : null;
      if (rangeless) return { reason: rangeless.reason, contactId: current.id, at: view.time, basis: "current-receiver-forecast",
        summary: rangeless.summary, recovery: rangeless.recoveries.join(" "),
        ...(rangeless.alongRangedTracks.length ? { alongRangedTracks: rangeless.alongRangedTracks } : {}), ...(also.length ? { also } : {}) };
      return { reason, contactId: current.id, at: view.time, basis: "current-receiver-forecast",
        summary: describe(reason, current.id, row), recovery: remedyFor(reason, row, current.id),
        ...(reason === "target-occluded" && friendlyOccluder(view, ship, row.blocker, current.id) ? (({ recovery, ...geometry }) => ({ friendlyOccluder: geometry }))(friendlyOccluder(view, ship, row.blocker, current.id)) :
          reason === "friendly-beam-obstruction" && (row.blocker?.id ?? row.friendlyObstruction?.blocker?.id) ?
            { friendlyOccluder: { blockerId: row.blocker?.id ?? row.friendlyObstruction.blocker.id, own: true } } : {}),
        ...(also.length ? { also } : {}) };
    }
    if (contacts.some(c => c.kind === "track")) return null;
    const own = rangingSensors(ship), relays = view.scope === "commander" ? view.own.filter(s => s.id !== ship.id && s.alive !== false &&
      (s.layer ?? 0) === (ship.layer ?? 0) && s.inventory?.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId)).map(s => s.id) : [];
    const bearings = contacts.filter(c => c.kind === "bearing").length;
    const staleTracks = contacts.filter(c => c.kind === "track").length;
    return { reason: "no-fresh-ranged-track", at: view.time, basis: "current-receiver-evidence",
      summary: `No fresh ranged track on this hull: ${bearings} bearing-only and ${staleTracks} stale/aging track hypotheses (neither qualifies). ` +
        `Own active ranging: ${own.length ? own.join(", ") : "none"}; allied sensor hardware for potential relay: ${relays.length ? relays.slice(0, 3).join(", ") +
          (relays.length > 3 ? ` +${relays.length - 3}` : "") : "none"}.`,
      recovery: `${sensorRecovery(view, ship)} ${relays.length ? `Inspect allied sensor orders on ${relays.slice(0, 3).join(", ")}; a qualifying relay must be delivered to this hull. ` : ""}` +
        passiveRangeRecovery(view),
      note: "Bearing-only evidence never authorizes laser fire; a ranged track must still pass freshness, uncertainty and physical firing gates." };
  }
function fireControl(view, ship, full = false) {
    const report = ship.fireControl || view.source.turnReport?.ships?.[ship.id]?.fireControl;
    const effectWindow = [report?.startTime ?? null, report?.endTime ?? null];
    // Rows recorded under a since-merged ID are presented once, under the receiver's live canonical ID.
    const aliases = {}, merged = new Map();
    for (const raw of report?.targets || []) {
      const id = ctx.canonicalContact(view, raw.contactId, ship.id)?.id ?? raw.contactId;
      if (id !== raw.contactId) aliases[raw.contactId] = id;
      const old = merged.get(id);
      if (!old) { merged.set(id, { ...raw, contactId: id }); continue; }
      const late = (raw.at ?? -Infinity) > (old.at ?? -Infinity) ? raw : old;
      const withheld = { ...old.withheld };
      for (const [reason, n] of Object.entries(raw.withheld || {})) withheld[reason] = (withheld[reason] || 0) + n;
      merged.set(id, { ...old, ...late, contactId: id, withheld,
        ...Object.fromEntries(["pulsesEmitted", "evaluated", "eligible"].filter(k => ctx.finite(old[k]) || ctx.finite(raw[k]))
          .map(k => [k, (old[k] || 0) + (raw[k] || 0)])) });
    }
    const targets = [...merged.values()].map(raw => {
      const diagnostic = raw.occlusion || raw.friendlyObstruction;
      const blocker = diagnostic?.blocker || raw.blocker;
      const blockerName = blocker?.kind === "public-body" ?
        view.bodies.find(b => b.id === blocker.id)?.name || blocker.id : blocker?.id;
      const allWithheld = !raw.pulsesEmitted && !raw.eligible && Object.values(raw.withheld || {}).some(n => n > 0);
      const c = view.contacts.filter(c => ctx.receiverHoldsContact(view, ship, c, true) && ctx.matchesContact(c, raw.contactId))
        .sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a))[0];
      const epoch = c ? ctx.measurementEpoch(c) : raw.evidenceEpoch;
      const currentAge = ctx.finite(epoch) ? Math.max(0, view.time - epoch) : raw.evidenceAge ?? null;
      const evidenceStatus = currentAge === null ? "unknown" :
        currentAge > Math.min(raw.maxEvidenceAge ?? 180, 180) ? "stale" : currentAge <= 10 ? "fresh" : "aging";
      const trend = ctx.finite(raw.lastFireAt) ? {
        status: ctx.finite(epoch) && epoch <= raw.lastFireAt ? "support-not-updated-after-fire" : ctx.finite(epoch) ? "support-updated-after-fire" : "unknown",
        since: epoch ?? null, fireEpoch: raw.lastFireAt, basis: "delivered track support only; hit confirmation is unavailable by design",
        emissionChange: "unavailable",
        needed: "Comparable received emission/plume measurements before and after fire; no support is not proof emissions ceased.",
      } : raw.evidenceTrend;
      const alerts = [];
      if (allWithheld && blocker) alerts.push(raw.withheld["target-occluded"] >= raw.evaluated ?
        `All aim evaluations rejected: ${blockerName} blocks line of sight` : `Line of sight blocked: ${blockerName}`);
      if ((raw.firedEvidenceAge ?? 0) > ctx.staleFireSeconds)
        alerts.push(`Firing on evidence ${Math.round(raw.firedEvidenceAge)} s old`);
      if (raw.withheld?.["own-active-shield"] > 0)
        alerts.push(`Own shield: ${raw.withheld["own-active-shield"]} rejected evaluations; ${raw.pulsesEmitted ?? 0} emitted pulses`);
      const effects = raw.pulsesEmitted > 0 ? { shieldInterceptionTransients: null, hullDamageEvidence: null,
        latestShield: ctx.targetShieldSignal(view, ship, raw.contactId, effectWindow) } : null;
      const row = { ...ctx.pick(raw, ["contactId", "pulsesEmitted", "withheld", "firePolicy", "maxEvidenceAge", "evidenceAge",
        "uncertaintyRadiusKm", "reach", "at", "evaluated", "eligible", "firedEvidenceAge", "firedUncertaintyRadiusKm"]), allEvaluationsRejected: allWithheld,
        currentEvidence: { ...fireEvidence(view, ship, c), contactId: c?.id ?? raw.contactId, age: currentAge, status: evidenceStatus,
          kind: c?.kind ?? raw.currentEvidence?.kind ?? null,
          designationEligible: c?.weaponEvidence?.designationEligible ?? null },
        ...(blocker ? { blocker: { ...blocker, name: blockerName } } : {}), ...(alerts.length ? { alerts } : {}),
        ...(raw.friendlyObstruction ? { friendlyObstruction: { blockerId: raw.friendlyObstruction.blocker.id,
          ...ctx.pick(raw.friendlyObstruction.relation, ["at", "knowledgeEpoch", "delay", "alongKm", "clearanceKm",
            "requiredClearanceKm", "actualAngleRadians", "requiredAngleRadians", "suggestedSeparationKm"]),
          blockerFixAge: blockerFixAge(raw.friendlyObstruction),
          recovery: raw.friendlyObstruction.recovery } } : {}),
        ...(trend ? { evidenceTrend: trend } : {}),
        ...(effects ? { effects } : {}),
        ...(raw.withheld?.["own-active-shield"] > 0 ? { reason: "own-shield-blocking",
          recovery: "Link the shield with strategy:'sync-open', syncSystem:'laser' (lowered only for actual pulses), or adjust shield duty/facing; review lost protection." } : {}),
        ...(diagnostic?.recoveryForecast || raw.recoveryForecast ? { recoveryForecast: diagnostic?.recoveryForecast || raw.recoveryForecast } : {}),
        ...(full && (diagnostic?.relation || raw.relation) ? { relation: diagnostic?.relation || raw.relation } : {}) };
      return row;
    });
    const rank = row => ["stale", "unknown"].includes(row.currentEvidence.status) ? 0 :
      (row.currentEvidence.kind === "track" ? 8 : 0) + (row.currentEvidence.status === "fresh" ? 2 : 0) +
      (row.currentEvidence.designationEligible || row.eligible > 0 || row.pulsesEmitted > 0 ? 2 : 1);
    targets.sort((a, b) => rank(b) - rank(a) ||
      (a.currentEvidence.age ?? Infinity) - (b.currentEvidence.age ?? Infinity) || (b.at ?? 0) - (a.at ?? 0));
    const blockers = {}, occluders = new Map();
    for (const row of targets) {
      for (const [reason, count] of Object.entries(row.withheld || {})) blockers[reason] = (blockers[reason] || 0) + count;
      if (row.blocker && row.withheld?.["target-occluded"]) {
        const key = JSON.stringify([row.blocker.kind, row.blocker.id]);
        const entry = occluders.get(key) || { ...ctx.pick(row.blocker, ["kind", "id", "name"]), rejectedAimEvaluations: 0 };
        entry.rejectedAimEvaluations += row.withheld["target-occluded"];
        occluders.set(key, entry);
      }
    }
    const named = [...occluders.values()].sort((a, b) => b.rejectedAimEvaluations - a.rejectedAimEvaluations);
    const fresh = view.contacts.filter(c => ctx.receiverHoldsContact(view, ship, c) &&
      !c.mergedInto && !c.supersededBy && ctx.measurementEpoch(c) <= view.time &&
      (c.layer ?? 0) === (ship.layer ?? 0) &&
      c.kind === "track" && ctx.contactAge(view, c) !== null && ctx.contactAge(view, c) <= 10 && c.deliveredAt <= view.time)
      .sort((a, b) => Number(boundaryFireForecast(view, b, ship)?.eligible === true) - Number(boundaryFireForecast(view, a, ship)?.eligible === true) ||
        Number(b.weaponEvidence?.designationEligible === true) - Number(a.weaponEvidence?.designationEligible === true) ||
        ctx.contactAge(view, a) - ctx.contactAge(view, b));
    const warnings = [...shieldFireWarnings({ ...view, own: [ship] }), ...ctx.fireEvidenceWarnings(view, {}, [ship])];
    const standing = ctx.laserIntents(ship);
    const currentTargets = receiverFireTargets(view, ship, standing);
    const blocker = fireBlocker(view, ship, currentTargets, standing);
    const enabled = standing.some(s => s.enabled !== false);
    const current = { at: view.time, status: !enabled ? "disabled" :
      currentTargets.some(c => c.fireControl?.eligible === true) ? "eligible" : blocker ? "blocked" : "unavailable",
      basis: "Conditional firing forecast on current receiver-local delivered evidence, not last-rollout rejections.",
      ...(blocker ? { blocker } : {}) };
    const priorityIntents = standing.filter(s => s.mode === "track");
    const targetPriorities = priorityIntents.slice(0, 4).map(s => ({
      moduleIds: s.moduleIds, enabled: s.enabled !== false,
      omittedTargets: Math.max(0, (s.targetIds || [s.targetId]).filter(Boolean).length - 4),
      targets: (s.targetIds || [s.targetId]).filter(Boolean).slice(0, 4).map((id, index) => {
        const c = ctx.canonicalContact(view, id, ship.id);
        const forecast = boundaryFireForecast(view, c, ship);
        return { priority: index + 1, requestedId: id, contactId: c?.id ?? null,
          evidence: fireEvidence(view, ship, c),
          ...(forecast ? { forecast: ctx.pick(forecast, ["evaluatedAt", "eligible", "reasons", "conditional"]) } : {}) };
      }),
    }));
    const flightId = ctx.active(ship).contactId, flight = flightId ? ctx.canonicalContact(view, flightId, ship.id) : null;
    const fired = targets.filter(t => t.pulsesEmitted > 0).map(t => t.contactId);
    const arcs = ctx.fixedArcs(ship).map(arc => ({ ...arc, ...ctx.arcContacts(view, ship, arc) }));
    const spent = ctx.fireLedgerSummary(view, ship, full ? 8 : 3);
    const posture = !standing.length ? "no-lasers" : !enabled ? "hold-fire" :
      standing.every(s => s.enabled !== false) ? "weapons-free" : "mixed";
    return { ...(full ? { ownFire: ownFire(view, ship) } : {}), posture, standing, current, targetPriorities, omittedTargetPriorities: Math.max(0, priorityIntents.length - 4),
      engagement: { kind: "ship", id: ship.id, facet: "engagement" },
      ...(arcs.length ? { fixedArcs: arcs, fixedArcMeaning: ctx.fixedArcMeaning } : {}), ...(spent ? { spent } : {}),
      ...(targets.some(t => t.effects) ? { targetEffectMeaning: ctx.targetEffectMeaning,
        ...(targets.some(t => ctx.shieldSeenDuringFire(t.effects?.latestShield)) && ctx.shieldCounterNote(view) ?
          { shieldCounterNote: ctx.shieldCounterNote(view) } : {}) } : {}),
      history: { scope: "last-rollout", startTime: report?.startTime ?? null, endTime: report?.endTime ?? null,
        meaning: report?.evaluationCoverage === "operator-only" ?
          "Own emitted pulses in this window; current conditional forecasts assess firing gates. Aim-evaluation counters are unavailable." :
          "Target counts, blockers, occluders and recovery geometry below summarize this historical window, not current fire eligibility." },
      ...(blocker ? { blocker } : {}), ...(Object.keys(aliases).length ? { aliases } : {}),
      ...(flightId ? { flightTarget: { contactId: flight?.id ?? flightId, ...(flight && flight.id !== flightId ? { requestedId: flightId } : {}),
        sameAsFired: fired.length ? fired.includes(flight?.id ?? flightId) : null } } : {}),
      ...ctx.pick(report, ["startTime", "endTime"]),
      ...(Number.isFinite(report?.pulsesEmitted) ? { pulsesEmitted: report.pulsesEmitted,
        unattributedPulses: Math.max(0, report.pulsesEmitted - targets.reduce((n, t) => n + (t.pulsesEmitted || 0), 0)) } : {}),
      ...(full ? { modules: report?.modules ?? null } : {}),
      targets: full ? targets : targets.slice(0, 2), omittedTargets: full ? 0 : Math.max(0, targets.length - 2),
      staleTargets: targets.filter(t => t.currentEvidence.status === "stale").length,
      unknownEvidenceTargets: targets.filter(t => t.currentEvidence.status === "unknown").length,
      omittedStaleTargets: full ? 0 : targets.slice(2).filter(t => t.currentEvidence.status === "stale").length,
      ...(full ? { blockers } : { rejections: ctx.rejectionSummary(blockers, 3, targets) }),
      occluders: named.slice(0, 4), omittedOccluders: Math.max(0, named.length - 4),
      freshReceiverTargets: fresh.slice(0, 4).map(c => ({ contactId: c.id, evidenceAge: ctx.contactAge(view, c),
        evidence: fireEvidence(view, ship, c),
        designationEligible: c.weaponEvidence?.designationEligible ?? null,
        ...(boundaryFireForecast(view, c, ship) ? { forecast: ctx.pick(c.fireControl, ["evaluatedAt", "eligible", "reasons", "estimatedHitProbability", "cadenceReadyAt", "conditional", "unchecked"]) } : {}),
        inspect: { kind: "contact", id: c.id, shipId: ship.id, facet: "full" } })),
      omittedFreshReceiverTargets: Math.max(0, fresh.length - 4),
      eligibilityMeaning: "Fresh delivered evidence and last-rollout eligibility are not a current firing forecast; inspect reach, cadence and occlusion.",
      omittedEvaluations: report?.evaluationCoverage === "operator-only" ? null : report?.omittedEvaluations ?? 0,
      ...(report?.omittedSummaryEvaluations ? { omittedSummaryEvaluations: report.omittedSummaryEvaluations,
        omissionScope: "Summary-evicted evaluations can overlap CORE omissions; do not sum them." } : {}),
      countUnit: report?.evaluationCoverage === "operator-only" ? "own emitted pulses; one pulse can combine laser modules" :
        "withheld = rejected aim evaluations, not pulses/opportunities; one pulse can combine laser modules",
      warnings: full ? warnings : warnings.slice(0, 2), omittedWarnings: full ? 0 : Math.max(0, warnings.length - 2),
      details: { kind: "ship", id: ship.id, facet: "fire-control" } };
  }
const presentAge = (raw, c) => Object.fromEntries(["evidenceAge", "stale", "status"].filter(k => k in raw).map(k => [k, c[k]]));
const uniqueContacts = (contacts, at, aliases = {}) => {
    const seen = new Map();
    for (const c of contacts) {
      if (c.supersededBy || c.mergedInto || aliases[c.id]) continue;
      if (ctx.finite(c.deliveredAt) && c.deliveredAt > at ||
          ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) > at) continue;
      const key = !c.origin && c.ownerId === undefined && c.receiverId === undefined ? JSON.stringify(c) :
        JSON.stringify([c.ownerId ?? c.receiverId ?? null, c.origin ? [c.origin.observerId, c.origin.trackId] : c.id]);
      const old = seen.get(key);
      if (!old || (ctx.measurementEpoch(c) ?? -Infinity) > (ctx.measurementEpoch(old) ?? -Infinity)) seen.set(key, c);
    }
    return [...seen.values()].map(c => {
      const epoch = ctx.measurementEpoch(c), age = ctx.finite(epoch) && ctx.finite(at) ? Math.max(0, at - epoch) : null;
      const row = { ...c, evidenceAge: age, stale: age === null || age > 180,
        status: age === null ? "stale" : ctx.ageState(age) };
      ctx.originalContacts.set(row, c);
      return row;
    });
  };
    return {
      SHIELD_TIMELINE_BASIS, acquisitionCompareId, acquisitionCue, acquisitionDiagnostic,
      acquisitionFreshSeconds, acquisitionGate, acquisitionHullOrder, acquisitionIdOrder,
      acquisitionLine, acquisitionOrder, acquisitionPayload, acquisitionPicture,
      acquisitionRecovery, acquisitionSummary, acquisitionWarning, activeEchoBeams,
      apertureCoverage, apertureMatrix, bearingAcquisition, bearingRangeDiagnosis, blockerFixAge,
      boundaryFireForecast, contactAcquisition, contactDirection, contactGuidance, cueDirection,
      currentAcquisitionEvidence, editableAutoSensor, engagementContacts, engagementForecast,
      engagementLineage, engagementMatrix, engagementRecovery, engagementSummary,
      evidenceFireControl, fireBlocker, fireControl, fireEvidence, fireGateView,
      fixedRefreshAperture, fixedRefreshCue, fresherCue, friendlyOccluder, guidanceWarnings,
      hardwareCapabilityWarning, jammedEchoReference, jammingSummary, jammingWarnings,
      linkedSensorGroup, localAcquisitionContact, ownFire, ownFireHeadlines, ownNoiseReports,
      passiveRangeRecovery, patternOccupiedHulls, presentAge, rangingDiagnosis, rangingSensors,
      rankFireReasons, receiverDiagHelpers, receiverFireTargets, receiverNoiseDiagnostic,
      receiverNoiseWarning, receiverTracks, sensingDiagnostics, sensorApertures, sensorTrustAnomalies,
      cueCard, sensorCueDiagnostics, sensorCueSummary, sensorRecovery, sensorShieldCoupling, sensorWriter,
      sensorWriters, shieldCoverage, shieldCoverageWarnings, shieldFireWarnings, shieldLaserPlan,
      shieldRechargeClock, shieldTimeline, shieldTimelineWarnings, strikeRefreshAcquisition,
      strikeTerminalRefresh, uniqueContacts, unlistedFireTargets, viewJamCeiling,
    };
  }
  return { create };
});
