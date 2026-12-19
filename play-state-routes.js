(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayStateRoutes = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  function create(ctx, deps) {
function situationBoard(view, context = {}, full = false) {
    const preview = ctx.savedPreviewStatus(view, context.draft, context.savedPreview);
    const departures = new Map(preview.status === "compatible" ? (context.guidedManeuvers || []).filter(r =>
      r.snapshotId === preview.snapshotId && r.draftHash === preview.draftHash && r.alternative === undefined &&
      preview.shipIds?.includes(r.shipId) && ctx.finite(r.escapeCrossingAt) && r.escapeCrossingAt >= view.time)
      .map(row => [row.shipId, row]) : []);
    const sites = view.publicRelicSites.map(site => {
      const row = ctx.siteRow(view, site, departures), prior = context.current?.boardSites?.find(s => s.bodyId === site.bodyId);
      const lastCoveredEpoch = row.coverage.receivers.length ? view.time : prior?.lastCoveredEpoch ?? null;
      row.lastMeasurementEpoch = row.lastMeasurementEpoch ?? prior?.lastMeasurementEpoch ?? null;
      row.lastMeasurementAgeSeconds = row.lastMeasurementEpoch === null ? null : view.time - row.lastMeasurementEpoch;
      row.coverage = { ...row.coverage, lastCoveredEpoch,
        status: row.coverage.receivers.length ? "nominal-receiver-reach" : lastCoveredEpoch === null ?
          "no covering receiver reported; occupancy unknown" : `no nominal receiver coverage since t=${lastCoveredEpoch}; occupancy unknown` };
      return row;
    });
    const hulls = ctx.boardHulls(view, context), groups = [...new Set(hulls.map(h => `${h.status}:L${h.layer}`))].map(id => {
      const members = hulls.filter(h => `${h.status}:L${h.layer}` === id), nav = members[0];
      const range = key => { const n = members.map(h => h[key]).filter(ctx.finite); return n.length ? [Math.min(...n), Math.max(...n)] : null; };
      return { id, status: nav.status, layer: nav.layer, count: members.length,
        attention: [...new Set(members.flatMap(h => h.attention))], radiusKm: range("radiusKm"),
        boundaryKm: nav.boundaryKm, boundaryRatio: range("boundaryRatio"),
        outside: members.filter(h => h.boundary === "outside").length,
        radialVelocityKmPerSecond: range("radialVelocityKmPerSecond"), idleSeconds: range("idleSeconds"),
        orderAgeSeconds: range("orderAgeSeconds"), flightProgramAgeSeconds: range("flightProgramAgeSeconds"),
        nearestGateway: { distanceKm: (() => { const n = members.map(h => h.nearestGateway?.distanceKm).filter(ctx.finite); return n.length ? [Math.min(...n), Math.max(...n)] : null; })(),
          etaClasses: [...new Set(members.map(h => h.nearestGateway?.etaClass ?? "unknown"))] },
        relicRoutes: view.publicRelicSites.map(site => {
          const rows = members.map(h => h.relicRoutes.find(r => r.bodyId === site.bodyId));
          const n = rows.map(r => r?.distanceKm).filter(ctx.finite);
          return { bodyId: site.bodyId, distanceKm: n.length ? [Math.min(...n), Math.max(...n)] : null,
            etaClasses: [...new Set(rows.map(r => r?.etaClass ?? "unknown"))] };
        }), ships: members,
        inspect: { kind: "board", id, facet: "groups" } };
    }).sort((a, b) => {
      const priority = g => g.attention.includes("outside-boundary") ? 0 : g.attention.includes("coasting-away") ? 1 : g.attention.length ? 2 : 3;
      return priority(a) - priority(b) || a.id.localeCompare(b.id);
    });
    const comparison = ctx.changes(context.current || ctx.semanticSnapshot(view, context), context.baseline, context);
    const relevant = comparison.changes.filter(c => c.subject === "contacts" || c.details?.facet === "cargo" ||
      c.subject === "ships" && ["alive", "owned-hardware", "failure", "program"].includes(c.field))
      .sort((a, b) => Number(b.subject === "ships") - Number(a.subject === "ships") ||
        Number(/index/.test(b.field)) - Number(/index/.test(a.field)));
    return { schema: "commander-board/1", sites, ...ctx.cargoBrief(view, context), hullGroups: groups, changes: { status: comparison.status,
      baselineEpoch: context.baseline?.epoch ?? null, items: relevant.slice(0, 4).map(row => ({
        ...ctx.pick(row, ["subject", "id", "field", "details", "interpretation"]),
        ...(["alive", "failure"].includes(row.field) ? ctx.pick(row, ["before", "after"]) : {}) })),
      total: relevant.length, omitted: Math.max(0, relevant.length - 4),
      bySubject: Object.fromEntries([...new Set(relevant.map(row => row.subject))]
        .map(subject => [subject, relevant.filter(row => row.subject === subject).length])),
      inspect: { kind: "changes", facet: "full", snapshotId: comparison.snapshotId },
      values: "Before/after values remain in the named changes pages." },
      combat: ctx.combatSummary(view), meaning: "Coasting/reserve is valid. Unknown occupancy is not empty; nominal coverage is not detection. Details page by board/site/group ID." };
  }
function orderStatus(view, command = {}) {
    command ||= {};
    const changed = new Set((command.groups || []).filter(deps.Commands.hasOrder).flatMap(g => g.shipIds));
    const held = new Set(deps.Commands.holdIds(command));
    const rows = view.own.map(ship => {
      const task = deps.Commands.taskSummary(ship, view.time, view);
      const available = ship.alive !== false && (!ship.inventory || ship.inventory.some(m => m.hp > 0));
      const noOrder = !ship.flight && task.task === "idle-coast";
      const decision = !available ? "unavailable" : changed.has(ship.id) ? "new-order" : held.has(ship.id) ? "hold" :
        command.continue?.includes(ship.id) ? "continue" : "unaddressed";
      const staged = command.groups?.filter(g => g.shipIds?.includes(ship.id)) || [];
      const flight = staged.findLast(g => g.flight)?.flight, draft = staged.findLast(g => g.captain)?.captain;
      const changes = [...new Set(staged.flatMap(g => Object.keys(g).filter(k => !["shipIds", "flight", "captain"].includes(k))))];
      const label = view.source.submitted ? "sealed" : "draft";
      const next = !available ? "-" : decision === "unaddressed" ? "needs order" : decision !== "new-order" ? `unchanged (${decision})` :
        `${label}: ${flight ? `flight ${ctx.flightLabel(flight)}` : "flight unchanged"}${changes.length ? `; ${changes.join(",")}` : ""}${draft ? "; captain" : ""}`;
      return [ship.id, !available ? "destroyed" : noOrder ? "no-order" : task.task === "idle-coast" ? "idle" : "active",
        ctx.active(ship).mode, ctx.flightStatus(ship, view.time), decision, next,
        draft ? `installed now: ${ctx.captainPolicy(view, ship, true)} | at boundary (${label}): ${ctx.captainPolicy(view, { ...ship, captain: { ...ship.captain, program: draft, compilation: undefined, pending: undefined },
          officerRouting: { ...ship.officerRouting, mode: null } }, true, true)}` : ctx.captainPolicy(view, ship, true)];
    });
    const priority = row => ["no-order", "idle", "active", "destroyed"].indexOf(row[1]);
    rows.sort((a, b) => priority(a) - priority(b) || String(a[0]).localeCompare(String(b[0])));
    return { columns: ["shipId", "task", "standingMode", "flightStatus", "decision", "atBoundary", "captain"],
      total: rows.length, idle: rows.filter(r => r[1] === "idle").length, noOrder: rows.filter(r => r[1] === "no-order").length,
      rows, omitted: 0,
      meaning: "task/standingMode/flightStatus are installed now. atBoundary is the draft or sealed change that installs when this boundary resolves. Idle/no-order hulls first; continue/hold acknowledge but do not assign a task. Captain cells show installed now and at boundary; hold/no-captain disables model wakes, not reflexes. Set captain orders with set_captain_orders; captainCoverage gives coming-window consequences. Inspect officers policy for exact module owners and conditional overrides." };
  }
function routeStep(leg) {
    const target = leg.objective || leg, point = target.kind === "point" ? target : target.point;
    const id = target.bodyId || target.nodeId || target.shipId || target.contactId || target.cargoId || target.targetId ||
      leg.until?.bodyId || leg.until?.contactId;
    return [leg.mode || leg.kind, id || (point && `${Math.round(point.x)},${Math.round(point.y)} km`),
      Number.isInteger(leg.toLayer) && `L${leg.toLayer}`].filter(Boolean).join(" ");
  }
function strategicOverview(view, context = {}) {
    if (view.scope !== "commander" || view.source.phase !== "planning") return null;
    const source = view.source, command = source.submitted ? source.ownPending :
      context.command ?? ctx.terminalDecisionInput(view, context.draft).command;
    const byShip = new Map(), groups = new Map(), timelines = new Map();
    for (const squadron of source.squadrons || []) for (const member of squadron.members)
      byShip.set(member.shipId, { squadron, role: member.role });
    const held = new Set(deps.Commands.holdIds(command || {}));
    const overview = { hulls: 0, idle: 0, reserves: 0, review: 0, groups: [], sites: [] };
    for (const ship of view.own) {
      if (ship.alive === false || ship.inventory && !ship.inventory.some(m => m.hp > 0)) continue;
      const { id, layer = 0 } = ship, legs = deps.Commands.remainingExecutableLegs(ship, view.time);
      const standing = ctx.active(ship);
      if (!legs.length && ["complete", "completed"].includes(ship.flightProgress?.status) &&
        (["orbit", "station", "rendezvous", "waypoint"].includes(standing.mode) || standing.maintainStation)) legs.push(standing);
      const { squadron, role } = byShip.get(id) || {}, formation = legs.find(leg => leg.mode === "formation");
      // Sensor networks are not command groups. A formation can span several squadrons,
      // and a squadron split between layers needs independently focusable subgroups.
      const kind = formation ? "formation" : squadron ? "squadron" : "solo";
      const key = JSON.stringify([layer, squadron?.id, formation ? [formation.id, formation._formation?.startedAt,
        formation._formation?.members ?? formation._formationMembers, ship.flight.legs?.indexOf(formation)] : null,
        kind === "solo" ? id : null]);
      if (!groups.has(key)) groups.set(key, { kind, layer, members: [],
        ...(formation ? { formation: formation.id } : {}),
        ...(squadron ? { squadron: squadron.id, name: squadron.name, phase: squadron.activePhase,
          enabled: squadron.enabled, objective: squadron.objective && routeStep(squadron.objective),
          hold: squadron.status?.escalationHold?.type } : {}) });
      const task = deps.Commands.taskSummary(ship, view.time, view), cargo = ctx.captureSlots(view, ship).loaded;
      const clocks = ctx.captureTimelines(view, ship).filter(clock => !clock.targetId ||
        (clock.moduleId && ship.inventory?.some(m => m.id === clock.moduleId && m.hp > 0 && m.captureState?.flight?.mode === "capture")) ||
        legs.some(f => f.mode === "capture" && (f.bodyId || f.cargoId) === clock.targetId));
      for (const clock of clocks) if (clock.targetId) {
        if (!timelines.has(clock.targetId)) timelines.set(clock.targetId, []);
        timelines.get(clock.targetId).push(ctx.pick(clock, ["shipId", "travel", "excavation", "coupling", "escape", "eta", "blocked", "risk", "assumptions"]));
      }
      const reserve = cargo || clocks.length ? null :
        ctx.holdStatus(view, ship, (task.task === "idle-coast" ? task.idleSince : ship.flight?.startedAt) ?? -Infinity);
      const idle = !reserve && !cargo && task.task === "idle-coast", status = ctx.flightStatus(ship, view.time);
      const intervention = deps.CaptainOrders.lastIntervention(ship, source.turnReport);
      const captain = ship.captain || {}, intent = deps.CaptainOrders.tacticalBriefing(captain.fleetDirective?.program || captain.program);
      const reassessment = captain.watchReview?.status === "proposal" ? captain.watchReview.summary :
        ctx.officerFailureDecision(ship, view)?.error || source.turnReport?.captainAttention?.[id]?.error;
      const issues = [
        ship.flightProgress?.failure?.code || (["failed", "stale", "stalled", "invalid", "waiting-for-navigation"].includes(status) && status),
        reserve?.due && "reserve due", ctx.captainAttention(ship, view) && "captain attention",
        (ctx.officerFailing(ship, view) || source.turnReport?.captainAttention?.[id]?.error) && "officer failure",
        captain.watchReview?.status === "proposal" && "watch review",
        squadron?.status?.escalationHold?.type, intervention?.resumeStatus || (intervention && "intervention"),
        !intervention && ship.flightOwner?.kind && ship.flightOwner.kind !== "commander" && `${ship.flightOwner.kind} flight`,
      ].filter(Boolean);
      const edits = command?.groups?.filter(row => row.shipIds?.includes(id) && deps.Commands.hasOrder(row)) || [];
      const flight = edits.findLast(row => row.flight)?.flight, directive = edits.findLast(row => row.captain || row.briefing !== undefined);
      const nextIntent = directive && deps.CaptainOrders.tacticalBriefing(ctx.stagedProgram(ship, [directive]));
      const next = [flight && (flight.legs || [flight]).map(routeStep).join(" → "),
        directive && (directive.captain ? "captain" : "briefing")].filter(Boolean).join(" · ") ||
        (edits.length ? "edit" : held.has(id) ? "hold" : command?.continue?.includes(id) ? "continue" : null);
      const route = legs.map(routeStep);
      for (const clock of clocks) if (clock.targetId && !route.includes(`capture ${clock.targetId}`) &&
          ship.inventory?.some(m => m.hp > 0 && m.captureState?.flight?.mode === "capture" &&
            (m.captureState.flight.bodyId || m.captureState.flight.cargoId) === clock.targetId))
        route.push(`module capture ${clock.targetId}`);
      groups.get(key).members.push({ id, name: ship.name || id, role, route: route.join(" → ") || status,
        status, idle, cargo, reserve, issues, ...(intent ? { intent } : {}),
        ...(nextIntent ? { nextIntent } : {}), ...(reassessment ? { reassessment } : {}),
        ...(intervention ? { intervention: ctx.pick(intervention, ["at", "action", "flightOwner", "resumeStatus"]) } : {}),
        ...(next ? { [source.submitted ? "sealed" : "draft"]: next } : {}) });
      overview.hulls++;
      if (idle) overview.idle++;
      if (reserve) overview.reserves++;
      if (issues.length) overview.review++;
    }
    overview.groups = [...groups.values()];
    const sites = new Map(view.publicRelicSites.map(site => [site.bodyId, "public start"]));
    for (const fix of ctx.fixes(view)) if (fix.bodyId && !sites.has(fix.bodyId)) sites.set(fix.bodyId, "delivered fix");
    for (const id of timelines.keys()) if (!sites.has(id) && view.bodies.some(b => b.id === id)) sites.set(id, "own task");
    for (const [bodyId, basis] of sites) {
      const site = ctx.siteRow(view, { bodyId }), survey = ctx.surveyRow(view, { id: bodyId });
      overview.sites.push({ bodyId, name: site.name, basis, occupancy: "unknown",
        status: ["secured", "no-relic-found"].includes(survey.status) ? survey.status : site.ownTasking.status,
        assigned: site.ownTasks.map(t => t.shipId), timelines: timelines.get(bodyId) || [],
        nominalReceivers: site.coverage.receivers.length, rangedHypotheses: site.enemyEvidenceCount,
        lastMeasurementEpoch: site.lastMeasurementEpoch });
    }
    return overview;
  }
function compactOverview(overview) {
    // Merge identical summaries, not hulls. IDs beyond the detailed task table
    // remain directly addressable even when every hull is flying independently.
    const rows = new Map(), intents = new Map();
    const mention = text => {
      if (!intents.has(text)) intents.set(text, `i${intents.size + 1}`);
      return intents.get(text);
    };
    for (const group of overview.groups) for (const m of group.members) {
      const label = [group.formation, group.squadron, group.phase].filter(Boolean).join("/") || "solo";
      const details = [`L${group.layer}`, label, m.route,
        ...[m.idle && "idle", m.cargo && `cargo ${m.cargo}`, m.reserve && `reserve${m.reserve.purpose ? `: ${m.reserve.purpose}` : ""}`,
          ...m.issues, m.intent && mention(m.intent), m.draft && `draft: ${m.draft}`, m.sealed && `sealed: ${m.sealed}`,
          m.nextIntent && `next ${mention(m.nextIntent)}`].filter(Boolean)];
      const signature = JSON.stringify(details);
      if (!rows.has(signature)) rows.set(signature, [[], ...details]);
      rows.get(signature)[0].push(m.id);
    }
    return { standing: [...rows.values()], ...(intents.size ? { intent: Object.fromEntries([...intents].map(([text, key]) =>
      [key, text.length > 80 ? `${text.slice(0, 79)}…` : text])) } : {}), ...(overview.sites.length ? {
      sites: overview.sites.map(s => [s.bodyId, s.basis, s.status,
        ...s.timelines.map(t => [t.shipId, t.blocked ? "blocked" : t.eta === null ? "unknown" : `conditional t=${Math.round(t.eta)}`])]) } : {}) };
  }
function ownHullDecisions(view, command = view.source.ownPending || {}) {
    const rounded = (n, digits) => ctx.finite(n) ? Number(n.toFixed(digits)) : null;
    const priority = ship => Number(!!ship.flightProgress?.failure) * 8 +
      Number(!!ctx.captainAttention(ship, view) || ctx.officerFailing(ship, view)) * 4 +
      Number(ctx.captureSlots(view, ship).loaded > 0) * 2 + Number(["failed", "complete-coasting"].includes(ctx.flightStatus(ship, view.time)));
    const own = view.own.filter(s => s.alive !== false).sort((a, b) => priority(b) - priority(a));
    const orders = new Map(orderStatus(view, command).rows.map(row => [row[0], row]));
    const table = { columns: ["shipId", "layer", "posKm", "velKmS", "hp", "cargo", "activeFlight", "status", "task", "goal", "reserve",
      "decision", "atBoundary", "captain"],
      total: own.length, omitted: Math.max(0, own.length - 12),
      ...(own.length > 12 ? { inspect: { tool: "inspect", arguments: { kind: "ship" } } } : {}),
      rows: own.slice(0, 12).map(ship => {
        const task = deps.Commands.taskSummary(ship, view.time, view), cargo = ctx.captureSlots(view, ship).loaded;
        const capturing = deps.Commands.remainingExecutableLegs(ship, view.time).some(leg => leg.mode === "capture") ||
          ship.extraction?.active ||
          ship.inventory?.some(m => m.hp > 0 && (m.captureState?.flight ?? m.mission)?.mode === "capture");
        const reserve = cargo || ship.cargoCount || ship.carryingRelic || capturing ? null :
          ctx.holdStatus(view, ship, (task.task === "idle-coast" ? task.idleSince : ship.flight?.startedAt) ?? -Infinity);
        const hp = key => ship[key] ?? (ship.inventory?.every(m => ctx.finite(m[key])) ?
          ship.inventory.reduce((n, m) => n + m[key], 0) : null);
        return [ship.id, ship.layer, [rounded(ship.x, 1), rounded(ship.y, 1)],
          [rounded(ship.vx, 3), rounded(ship.vy, 3)], [hp("hp"), hp("maxHp")], cargo,
          ctx.active(ship).mode, ctx.flightStatus(ship, view.time),
          task.task === "idle-coast" ? reserve ? "deliberate-reserve" : "idle-no-task" : task.task,
          ctx.mission(view, ship).goal, reserve ? ctx.pick(reserve, ["purpose", "due", "reviewAt", "reviewTurn"]) : null,
          ...orders.get(ship.id).slice(4)];
      }) };
    if (table.rows.length >= 3) for (const field of ["goal", "decision", "atBoundary", "captain"]) {
      const index = table.columns.indexOf(field), value = table.rows[0][index];
      if (field === "goal" && value?.condition !== "indefinite-coast") continue;
      if (!table.rows.every(row => field === "goal" ? row[index]?.condition === value.condition &&
        row[index].elapsed === value.elapsed : row[index] === value)) continue;
      (table.sharedByRows ||= {})[field] = value;
      table.columns.splice(index, 1);
      for (const row of table.rows) row.splice(index, 1);
    }
    return table;
  }
function routeExposure(view, path, limit = 8, options = {}) {
    const points = path.points || [], start = points[0]?.time;
    if (!ctx.finite(start)) return null;
    const captureAt = path.captureApproach?.captureReady?.epoch ?? path.milestones?.captureGeometryAt;
    const through = Math.max(start, Math.min(options.through ?? points.at(-1).time, points.at(-1).time,
      path.failure?.code === "PREDICTED_SURFACE_IMPACT" && ctx.finite(path.failure.time) ? path.failure.time : Infinity));
    const requestedThrough = options.requestedThrough ?? through;
    const reach = view.rules.engagementRange ?? 2000, rows = [];
    const hull = view.own.find(s => s.id === (path.id || path.shipId));
    const blastReach = (view.rules.blastRadius ?? 12) + Math.max(0, hull?.radius ?? 0);
    const blastNominal = [], blastPossible = [];
    const nominal = [], possibleIntervals = [], assessed = [], legs = new Map();
    const unionSeconds = intervals => intervals.reduce((sum, [from, to]) => sum + to - from, 0);
    const addInterval = (intervals, from, to) => {
      let lo = 0, hi = intervals.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (intervals[mid][1] < from) lo = mid + 1; else hi = mid;
      }
      if (intervals[lo]?.[0] <= from && intervals[lo][1] >= to) return;
      let end = lo;
      while (end < intervals.length && intervals[end][0] <= to) {
        from = Math.min(from, intervals[end][0]); to = Math.max(to, intervals[end][1]); end++;
      }
      intervals.splice(lo, end - lo, [from, to]);
    };
    for (const [i, point] of points.entries()) {
      if (point.time > through) break;
      const key = point.legIndex ?? 0, end = Math.min(points[i + 1]?.time ?? point.time, through);
      const leg = legs.get(key) || { legIndex: key, mode: point.mode ?? null, modes: [], start: point.time,
        through: point.time, nominal: [], possible: [], assessed: [] };
      if (!leg.modes.includes(point.mode ?? null)) leg.modes.push(point.mode ?? null);
      const next = points[i + 1];
      if (end > point.time && (next.layer ?? 0) === (point.layer ?? 0) && next.segment === point.segment) {
        addInterval(assessed, point.time, end); addInterval(leg.assessed, point.time, end);
      }
      leg.through = Math.max(leg.through, end); legs.set(key, leg);
    }
    const interval = (x, y, dx, dy, radius, duration) => {
      const a = dx * dx + dy * dy, c = x * x + y * y - radius * radius;
      if (!a) return c <= 0 ? [0, duration] : null;
      const b = 2 * (x * dx + y * dy), discriminant = b * b - 4 * a * c;
      if (discriminant < 0) return null;
      const root = Math.sqrt(discriminant), lo = Math.max(0, (-b - root) / (2 * a)),
        hi = Math.min(duration, (-b + root) / (2 * a));
      return hi >= lo ? [lo, hi] : null;
    };
    const knownBand = (c, band) => ["present", "weak"].includes(c.bands?.[band]?.state) &&
      ctx.finite(c.bands[band].epoch) && c.bands[band].epoch <= view.time && view.time - c.bands[band].epoch <= 180 &&
      ctx.contactAge(view, c) >= 0 && ctx.contactAge(view, c) <= 180;
    const unranged = { laser: 0, warhead: 0 };
    for (const c of view.contacts) if (c.kind === "bearing" && !c.mergedInto && !c.supersededBy &&
        ctx.finite(c.deliveredAt) && c.deliveredAt <= Math.min(start, view.time) &&
        ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= Math.min(start, view.time))
      for (const band of ["laser", "warhead"]) if (knownBand(c, band)) unranged[band]++;
    const contacts = view.contacts.filter(c => !c.mergedInto && !c.supersededBy && c.kind === "track" &&
      [c.x, c.y, c.vx, c.vy].every(ctx.finite) &&
      ctx.finite(ctx.measurementEpoch(c)) && ctx.measurementEpoch(c) <= Math.min(start, view.time) &&
      ctx.finite(c.deliveredAt) && c.deliveredAt <= Math.min(start, view.time));
    for (const c of contacts) {
      const epoch = c.stateEpoch ?? c.epoch ?? ctx.measurementEpoch(c), age = start - ctx.measurementEpoch(c);
      const state = c.stateEpoch === undefined && c.epoch === undefined ? { ...c, stateEpoch: epoch } : c;
      const sigma = at => deps.Commands.strikePositionSigma(state, at,
        view.rules.sensing?.assumedAcceleration ?? deps.Parameters.assumedAcceleration);
      const relative = p => ({ x: p.x - c.x - c.vx * (p.time - epoch), y: p.y - c.y - c.vy * (p.time - epoch) });
      let first = null, seconds = 0, possibleFirst = null, possibleSeconds = 0, closest = Infinity, closestAt = null;
      let blastFirst = null, blastSeconds = 0, blastPossibleFirst = null, blastPossibleSeconds = 0;
      for (const [i, p] of points.entries()) {
        if (p.time > through || (p.layer ?? 0) !== (c.layer ?? 0)) continue;
        const r = relative(p), d = Math.hypot(r.x, r.y);
        if (d < closest) { closest = d; closestAt = p.time; }
        if (d <= reach) first ??= p.time;
        if (ctx.finite(sigma(p.time)) && d <= reach + 3 * sigma(p.time)) possibleFirst ??= p.time;
        if (d <= blastReach) blastFirst ??= p.time;
        if (ctx.finite(sigma(p.time)) && d <= blastReach + 3 * sigma(p.time)) blastPossibleFirst ??= p.time;
        const q = points[i + 1], dt = q && Math.min(q.time, through) - p.time;
        if (!(dt > 0) || (q.layer ?? 0) !== (p.layer ?? 0) || q.segment !== p.segment) continue;
        const end = relative(q), full = q.time - p.time, dx = (end.x - r.x) / full, dy = (end.y - r.y) / full;
        const v2 = dx * dx + dy * dy, t = v2 ? Math.max(0, Math.min(dt, -(r.x * dx + r.y * dy) / v2)) : 0;
        const min = Math.hypot(r.x + dx * t, r.y + dy * t);
        if (min < closest) { closest = min; closestAt = p.time + t; }
        const inside = interval(r.x, r.y, dx, dy, reach, dt);
        if (inside) {
          const from = p.time + inside[0], to = p.time + inside[1];
          first = Math.min(first ?? Infinity, from); seconds += inside[1] - inside[0];
          addInterval(nominal, from, to); addInterval(legs.get(p.legIndex ?? 0).nominal, from, to);
        }
        const envelope = sigma(p.time + dt), possible = ctx.finite(envelope) ?
          interval(r.x, r.y, dx, dy, reach + 3 * envelope, dt) : null;
        if (possible) {
          const from = p.time + possible[0], to = p.time + possible[1];
          possibleFirst = Math.min(possibleFirst ?? Infinity, from); possibleSeconds += possible[1] - possible[0];
          addInterval(legs.get(p.legIndex ?? 0).possible, from, to); addInterval(possibleIntervals, from, to);
        }
        const blast = interval(r.x, r.y, dx, dy, blastReach, dt);
        if (blast) {
          blastFirst = Math.min(blastFirst ?? Infinity, p.time + blast[0]); blastSeconds += blast[1] - blast[0];
          addInterval(blastNominal, p.time + blast[0], p.time + blast[1]);
        }
        const possibleBlast = ctx.finite(envelope) ? interval(r.x, r.y, dx, dy, blastReach + 3 * envelope, dt) : null;
        if (possibleBlast) {
          blastPossibleFirst = Math.min(blastPossibleFirst ?? Infinity, p.time + possibleBlast[0]);
          blastPossibleSeconds += possibleBlast[1] - possibleBlast[0];
          addInterval(blastPossible, p.time + possibleBlast[0], p.time + possibleBlast[1]);
        }
      }
      if (!ctx.finite(closest)) continue;
      rows.push({ contactId: c.id, receiverId: c.ownerId ?? c.receiverId ?? null,
        weaponBands: ["laser", "warhead"].filter(b => knownBand(c, b)),
        observedAt: ctx.measurementEpoch(c), observationAgeSeconds: age, positionEpoch: epoch,
        uncertainty: { positionSigmaKm: c.positionSigma ?? null, velocitySigmaKmPerS: c.velocitySigma ?? null,
          sigmaAtClosestKm: sigma(closestAt), envelope: "3σ radial screening envelope from the reported state epoch; not a maneuver bound or calibrated probability" },
        firstInsideAt: first, exposedSeconds: seconds, possibleFirstInsideAt: possibleFirst,
        possibleExposedSeconds: ctx.finite(sigma(through)) ? possibleSeconds : null, closestApproachKm: closest, closestAt,
        blastClosePass: { firstAt: blastFirst, seconds: blastSeconds, possibleFirstAt: blastPossibleFirst,
          possibleSeconds: ctx.finite(sigma(through)) ? blastPossibleSeconds : null } });
    }
    rows.sort((a, b) => (a.possibleFirstInsideAt ?? a.firstInsideAt ?? Infinity) - (b.possibleFirstInsideAt ?? b.firstInsideAt ?? Infinity) ||
      a.closestApproachKm - b.closestApproachKm || a.contactId.localeCompare(b.contactId));
    const threat = (band, blast) => {
      const known = rows.filter(r => r.weaponBands.includes(band));
      const first = known.map(r => blast ? r.blastClosePass.possibleFirstAt : r.possibleFirstInsideAt).filter(ctx.finite);
      return { rangedHypotheses: known.length, bearingOnlyHypotheses: unranged[band],
        firstPossibleExposureAt: first.length ? Math.min(...first) : null,
        maxNominalSeconds: known.length ? Math.max(...known.map(r => blast ? r.blastClosePass.seconds : r.exposedSeconds)) : null,
        maxPossibleSeconds: !known.length || known.some(r => r.possibleExposedSeconds === null) ? null :
          Math.max(...known.map(r => blast ? r.blastClosePass.possibleSeconds : r.possibleExposedSeconds)),
        status: !known.length ? "unknown-no-fresh-ranged-band-evidence" : first.length ? "conditional-exposure" :
          known.some(r => r.possibleExposedSeconds === null) ? "unknown-uncertainty" : "outside-reference-in-cv-samples" };
    };
    const result = { conditional: true, assumedWeapon: "If each delivered enemy hypothesis carries a standard laser",
      assumedReachKm: reach, start, through, captureReadyAt: ctx.finite(captureAt) ? captureAt : null,
      firstInsideAt: rows.reduce((first, c) => c.firstInsideAt === null ? first : Math.min(first ?? Infinity, c.firstInsideAt), null),
      maxContactExposedSeconds: Math.max(0, ...rows.map(c => c.exposedSeconds)),
      closestApproachKm: rows.length ? Math.min(...rows.map(c => c.closestApproachKm)) : null,
      anyContactExposedSeconds: unionSeconds(nominal),
      firstRangeReliefAt: nominal[0]?.[1] ?? null,
      outsideNominalEnvelopeSeconds: rows.length ? Math.max(0, unionSeconds(assessed) - unionSeconds(nominal)) : null,
      anyContactPossibleExposedSeconds: !rows.length || rows.some(c => c.possibleExposedSeconds === null) ? null : unionSeconds(possibleIntervals),
      coverage: "all sampled route legs within preview; not pre-arrival-only",
      requestedThrough, unassessedAfterSeconds: Math.max(0, requestedThrough - through),
      unassessedWithinSeconds: Math.max(0, through - start - unionSeconds(assessed)),
      rangedHypotheses: rows.length,
      deliveredThreats: { laser: { referenceReachKm: reach, ...threat("laser", false) },
        payload: { referenceBlastRadiusKm: view.rules.blastRadius ?? 12, centreReachKm: blastReach, ...threat("warhead", true) },
        meaning: "Fresh delivered present/weak bands, not authenticated weapon fits, hull counts or firing predictions. Public reference envelopes are screening ranges, not hard weapon limits; future acquisition, manoeuvres, damage and unseen threats remain unknown." },
      blastClosePass: { referenceRadiusKm: view.rules.blastRadius ?? 12, ownRadiusKm: hull?.radius ?? null,
        centreReachKm: blastReach, closestApproachKm: rows.length ? Math.min(...rows.map(c => c.closestApproachKm)) : null,
        nominalSeconds: rows.length ? unionSeconds(blastNominal) : null,
        possibleSeconds: !rows.length || rows.some(c => c.blastClosePass.possibleSeconds === null) ? null : unionSeconds(blastPossible),
        firstAt: rows.reduce((first, c) => c.blastClosePass.firstAt === null ? first : Math.min(first ?? Infinity, c.blastClosePass.firstAt), null),
        possibleFirstAt: rows.reduce((first, c) => c.blastClosePass.possibleFirstAt === null ? first : Math.min(first ?? Infinity, c.blastClosePass.possibleFirstAt), null),
        status: !rows.length ? "unknown-no-qualified-range" : blastNominal.length ? "conditional-nominal-close-pass" :
          blastPossible.length ? "conditional-uncertainty-close-pass" : rows.some(c => c.blastClosePass.possibleSeconds === null) ?
            "unknown-uncertainty" : "no-close-pass-in-delivered-cv-samples",
        meaning: "If a delivered enemy hypothesis detonates at its estimated centre. Shields do not block blasts. Unknown fit/arming, manoeuvres, missing threats and detonations outside these samples remain unassessed; a clear public-surface route is not blast-safe." },
      status: rows.length ? "conditional-ranged-exposure" : "no-qualified-ranged-hypotheses; other threats unknown",
      legs: [...legs.values()].map(leg => ({ legIndex: leg.legIndex, mode: leg.mode, modes: leg.modes,
        start: leg.start, through: leg.through,
        unassessedSeconds: Math.max(0, leg.through - leg.start - unionSeconds(leg.assessed)),
        exposedSeconds: unionSeconds(leg.nominal),
        possibleExposedSeconds: !rows.length || rows.some(c => c.possibleExposedSeconds === null) ? null : unionSeconds(leg.possible) })),
      contacts: rows.slice(0, limit), omittedContacts: Math.max(0, rows.length - limit),
      basis: "Commander-delivered enemy ranged hypotheses only, constant-velocity contact assumption, piecewise-linear own preview samples within each local segment. Covers the sampled route through the stated epoch, including after arrival. Original evidence age is retained; future manoeuvres, enemy fit, firing gates, obstacles and damage are unknown. Conditional exposure, never survival. Union durations count overlapping hypotheses once; contact rows are not independent enemies." };
    return options.exactTimes ? result : ctx.compactNumbers(result);
  }
const readinessAssumptions = "Uncontested own-motion forecast; no enemy fire or future combat damage simulated. Readiness is geometry, not survival or protection.";
function routeThreatSummary(path) {
    const exposure = path.exposure, threats = exposure?.deliveredThreats;
    return { shipId: path.id ?? path.shipId,
      status: exposure ? "conditional-reference-screen" : "not-assessed-no-route-forecast",
      assumptions: readinessAssumptions,
      through: exposure?.through ?? null,
      ...(threats ? { laser: threats.laser, payload: threats.payload } : { knownThreats: "unknown" }),
      allEnemyReferenceExposureSeconds: exposure?.rangedHypotheses ? exposure.anyContactExposedSeconds : null,
      unassessedSeconds: exposure ? (exposure.unassessedWithinSeconds ?? 0) + (exposure.unassessedAfterSeconds ?? 0) : null,
      meaning: "Delivered-evidence CV/3sigma screening, not legality, protection or a survival ETA. Unknown/bearing-only threats and firing/cover remain unassessed.",
    };
  }
function rescueReadiness(view, command = {}, forecast = null) {
    const rows = [], seen = new Set(), duration = command.duration ?? view.source.commandLimits?.defaultDuration ?? 60;
    const requests = [...(command.reconfigure || []).filter(op => op.kind === "dock")];
    const topologyOwn = command.reconfigure?.length ? deps.Commands.projectTopology(view.own, command) : view.own;
    for (const ship of topologyOwn) {
      if (ship.alive !== false && ship.docking?.targetId && ship.docking.kind !== "rendezvous" && !ship.docking.rescue)
        requests.push({ ...ctx.pick(ship.docking, ["targetId", "moduleIds"]), kind: "dock", shipId: ship.id });
      const flight = command.groups?.findLast(g => g.shipIds?.includes(ship.id) && g.flight)?.flight || ship.flight;
      for (const leg of flight?.mode === "sequence" ? flight.legs : [flight])
        if (ship.alive !== false && leg?.mode === "rendezvous" && leg.shipId) requests.push({ kind: "rendezvous", shipId: ship.id, targetId: leg.shipId });
    }
    const clock = requests.length ? ctx.objectiveClock(view) : null;
    for (const request of requests) {
      const key = `${request.kind}:${request.shipId}:${request.targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const operationIndex = command.reconfigure?.indexOf(request) ?? -1;
      const pairOwn = operationIndex > 0 ? deps.Commands.projectTopology(view.own, {
        reconfigure: command.reconfigure.slice(0, operationIndex) }) : operationIndex === 0 ? view.own : topologyOwn;
      const source = pairOwn.find(s => s.id === request.shipId), target = pairOwn.find(s => s.id === request.targetId);
      if (!source || !target) continue;
      const member = source.localFleet?.members?.find(m => m.shipId === target.id);
      const sameFleet = member?.sameFleet === true || !!source.localFleetId && source.localFleetId === target.localFleetId;
      const range = [source.x, source.y, target.x, target.y].every(ctx.finite) ? Math.hypot(source.x - target.x, source.y - target.y) : null;
      const speed = [source.vx, source.vy, target.vx, target.vy].every(ctx.finite) ? Math.hypot(source.vx - target.vx, source.vy - target.vy) : null;
      const geometry = source.alive !== false && target.alive !== false && source.layer === target.layer &&
        range !== null && speed !== null && range <= (view.rules.dockRange ?? 1) && speed <= (view.rules.dockSpeed ?? .1);
      const required = view.rules.dockDwell ?? 10, dwell = geometry && sameFleet ? member?.dwell ?? null : 0;
      const ready = geometry && sameFleet && dwell !== null && dwell >= required;
      const path = forecast?.paths?.find(p => (p.id ?? p.shipId) === source.id), docking = path?.docking;
      const paired = docking?.targetId === target.id;
      const reunion = deps.Commands.rendezvousForecast(path, target.id, view.rules);
      const partial = request.moduleIds && request.moduleIds.length < (source.inventory?.length ?? 0);
      const immediate = request.kind === "dock" && ready;
      const completedAt = immediate ? view.time : reunion.completedDwellAt;
      const merged = request.kind === "dock" && (immediate && !partial || paired && docking.status === "merged");
      const transferred = request.kind === "dock" && (immediate && partial || paired && docking.status === "transferred");
      const associatedAt = ready ? view.time : reunion.associationAt;
      const hazards = (forecast?.paths || []).filter(p => [source.id, target.id].includes(p.id ?? p.shipId)).flatMap(p => {
        const impact = p.failure?.code === "PREDICTED_SURFACE_IMPACT" ? p.failure : null;
        const exposure = p.exposure?.contacts || [];
        return [...(impact && ctx.finite(impact.time) ? [{ shipId: p.id, at: impact.time, kind: "public-surface-impact" }] : []),
          ...exposure.filter(c => ctx.finite(c.possibleFirstInsideAt ?? c.firstInsideAt)).map(c => ({
            shipId: p.id, at: c.possibleFirstInsideAt ?? c.firstInsideAt, kind: "conditional-enemy-laser-exposure" }))];
      }).sort((a, b) => a.at - b.at);
      const hazard = hazards[0] || null, physicalAt = merged || transferred ? completedAt : associatedAt;
      const boundaryAt = view.time + duration;
      const surfaceImpactAt = hazards.find(h => h.kind === "public-surface-impact")?.at ?? null;
      const through = Math.min(forecast?.end ?? view.time, surfaceImpactAt ?? Infinity);
      const samples = (path?.dockingHistory || []).filter(sample => sample.targetId === target.id &&
        ctx.finite(sample.time) && sample.time <= through && (surfaceImpactAt === null || sample.time < surfaceImpactAt) &&
        sample.status !== "failed").map(sample => ({
          at: sample.time, distanceKm: ctx.finite(sample.distance) ? sample.distance : sample.before?.distance,
          relativeSpeedKmS: ctx.finite(sample.relativeSpeed) ? sample.relativeSpeed : sample.before?.speed,
        })).filter(sample => [sample.distanceKm, sample.relativeSpeedKmS].every(ctx.finite));
      const closest = samples.reduce((best, sample) => !best || sample.distanceKm < best.distanceKm ? sample : best, null);
      const limits = { distanceKm: view.rules.dockRange ?? 1, relativeSpeedKmS: view.rules.dockSpeed ?? .1 };
      const match = samples.find(sample => sample.distanceKm <= limits.distanceKm &&
        sample.relativeSpeedKmS <= limits.relativeSpeedKmS);
      const transferBoundaryAt = transferred ? completedAt : request.kind === "rendezvous" && associatedAt !== null ?
        Math.max(boundaryAt, associatedAt) : null;
      const survival = (forecast?.paths || []).filter(p => [source.id, target.id].includes(p.id ?? p.shipId)).map(p => ({
        shipId: p.id ?? p.shipId,
        surfaceImpactAt: p.failure?.code === "PREDICTED_SURFACE_IMPACT" ? p.failure.time : null,
        assessedThrough: Math.min(p.points?.at(-1)?.time ?? p.previewCoverage?.through ?? forecast.end,
          p.failure?.code === "PREDICTED_SURFACE_IMPACT" ? p.failure.time : Infinity),
        deliveredThreatExposureSeconds: p.exposure?.exposedSeconds ?? null,
        possibleDeliveredThreatExposureSeconds: p.exposure?.possibleExposedSeconds ?? null,
        exposureThrough: p.exposure?.through ?? null,
      }));
      const receiverPath = forecast?.paths?.find(p => (p.id ?? p.shipId) === target.id);
      const operationalAt = merged || transferred ? completedAt : null;
      const optimisticOperationalAt = operationalAt ?? transferBoundaryAt;
      const moving = request.moduleIds && !merged ? (source.inventory || []).filter(m => request.moduleIds.includes(m.id)) :
        source.inventory || [];
      const modules = [...(target.inventory || []), ...moving].filter(m => m.hp > 0 && !m.payloadId);
      const drives = modules.filter(m => m.type === "drive" && !ctx.finite(m.burnedOutAt)).length;
      const captureCapable = modules.some(m => m.type === "capture" && !m.cargo);
      const mass = modules.every(m => ctx.finite(m.mass)) ? modules.reduce((sum, m) => sum + m.mass, 0) : null;
      const assessedThrough = receiverPath?.points?.at(-1)?.time ?? receiverPath?.previewCoverage?.through ?? null;
      const impact = receiverPath?.failure?.code === "PREDICTED_SURFACE_IMPACT" ? receiverPath.failure : null;
      const postMergeAssessed = operationalAt !== null && assessedThrough > operationalAt &&
        !(impact && impact.time < operationalAt);
      const clearance = postMergeAssessed ? publicSurfaceStatus(receiverPath) : { status: "unassessed", through: null };
      if (ctx.finite(clearance.at) && clearance.at < operationalAt) {
        delete clearance.km; delete clearance.at; delete clearance.bodyId;
        clearance.minimum = "pre-merge minimum omitted; post-merge minimum unknown";
      }
      if (postMergeAssessed && impact && impact.time >= operationalAt) {
        clearance.status = "impact"; clearance.impactAt = impact.time;
      } else if (postMergeAssessed && !(clearance.through > operationalAt)) {
        clearance.status = "unassessed-post-merge-clearance";
      }
      const receiverFlight = command.groups?.findLast(g => g.shipIds?.includes(target.id) && g.flight)?.flight || target.flight;
      const geometryAt = receiverPath?.captureApproach?.captureReady?.epoch ?? receiverPath?.milestones?.captureGeometryAt ?? null;
      const objectiveDeadline = clock?.role === "attacker" && ctx.finite(clock.defenderLowerBound) ?
        clock.defenderLowerBound - (view.rules.captureDwell ?? 300) :
        clock?.role === "defender" ? clock.latestResumeAt ??
          clock.timeLimit - (clock.excavationRemaining ?? 0) - (view.rules.captureDwell ?? 300) : null;
      const continuity = receiverPath?.captureApproach?.continuity;
      const earliestEligibility = postMergeAssessed && ctx.finite(geometryAt) && (geometryAt >= operationalAt ||
        continuity && (!ctx.finite(continuity.firstLoss?.epoch) || continuity.firstLoss.epoch >= operationalAt)) ?
        Math.max(operationalAt, geometryAt) : null;
      const deadlineSlack = captureCapable && ctx.finite(objectiveDeadline) && ctx.finite(earliestEligibility ?? optimisticOperationalAt) ?
        objectiveDeadline - (earliestEligibility ?? optimisticOperationalAt) : null;
      const risk = [];
      if (deadlineSlack !== null && deadlineSlack < 0) risk.push("misses-objective-clock");
      if (hazard && ctx.finite(optimisticOperationalAt) && hazard.at <= optimisticOperationalAt)
        risk.push(hazard.kind === "public-surface-impact" ? "impact-before-operational" : "exposed-before-operational");
      if (postMergeAssessed && impact && impact.time >= operationalAt) risk.push("post-merge-impact");
      const chain = {
        gates: { proximityAt: geometry ? view.time : samples.find(s => s.distanceKm <= limits.distanceKm &&
          (completedAt === null || s.at <= completedAt))?.at ?? null,
          velocityMatchAt: geometry ? view.time : match && (completedAt === null || match.at <= completedAt) ? match.at : null,
          matchedByAt: ctx.finite(completedAt) ? completedAt - required : null,
          couplingCompleteAt: completedAt ?? (ready ? view.time : null),
          associationAt: associatedAt, transferBoundaryAt, mergeAt: merged ? completedAt : null,
          operationalAt, optimisticOperationalAt },
        operational: { status: operationalAt !== null ? forecast ? "integrated-topology" : "proposed-now; validation-required" :
          request.kind === "dock" ? "queued; coupling-required" : "not-queued; dock-still-required",
          secondsFromNow: operationalAt === null ? null : operationalAt - view.time,
          meaning: "Surviving modules retain their clocks with no extra refit delay." },
        postMerge: { receiverId: target.id, hardwareBasis: request.moduleIds && !merged ? "named-module-transfer" : "whole-source-merge-assumption",
          liveDrives: drives, mass, ratedAccelerationKmS2: mass > 0 && deps.Physical ? deps.Physical.driveRatedForce(drives) / mass : null,
          clearance, receiverFlightMode: receiverPath?.points?.find(p => ctx.finite(operationalAt) && p.time >= operationalAt)?.mode ??
            receiverFlight?.mode ?? null,
          escape: { status: !postMergeAssessed ? "unassessed-post-merge-route" : impact && impact.time >= operationalAt ?
            "predicted-surface-impact" : "sampled-route; escape-not-guaranteed",
          impactAt: postMergeAssessed && impact?.time >= operationalAt ? impact.time : null, through: postMergeAssessed ? assessedThrough : null,
          propulsion: drives ? "live-rated-thrust; future-damage/burnout-unknown" : "no-live-thrust" } },
        exposure: { firstRisk: hazard, span: [view.time, forecast?.end ?? view.time], readinessThrough: optimisticOperationalAt,
          firstLaserExposure: hazards.find(h => h.kind === "conditional-enemy-laser-exposure") ?? null,
          hulls: survival.map(s => ctx.pick(s, ["shipId", "possibleDeliveredThreatExposureSeconds", "exposureThrough"])),
          combatSurvival: "unknown",
          meaning: "Full own-path delivered CV screening, not a pre/post-merge partition. Exposure before readiness is a risk, not predicted destruction." },
        objective: clock?.role ? { role: clock.role, bodyId: clock.bodyId, deadlineAt: objectiveDeadline, captureCapable,
          deadlineMeaning: clock.role === "attacker" ? "Earliest unfinished-excavation cutoff; defender pauses/progress unknown" :
            "Latest resumption for own remaining work plus uninterrupted coupling",
          ownConditionalSecureAt: clock.earliestIfResumedNow ?? null, eligibilityAt: earliestEligibility,
          slackSeconds: deadlineSlack, status: !captureCapable ? "not-a-capture-rescue; clock-reference-only" : deadlineSlack === null ? "eligibility-unassessed" :
            deadlineSlack < 0 ? "misses-clock" : earliestEligibility === null ? "optimistic-bound-only" : "conditional" } : null,
        risk, status: risk.length ? "attention-required" : !postMergeAssessed ? "incomplete" : "conditional; not-survival",
        inspect: { tool: "inspect_preview", facet: "rescue", shipId: source.id, targetId: target.id },
      };
      rows.push({ kind: request.kind, shipId: source.id, targetId: target.id,
        ...(request.moduleIds ? { moduleIds: request.moduleIds } : {}),
        chain,
        current: { status: ready ? "ready" : !sameFleet ? "unassociated" : !geometry ? "geometry-not-met" : "coupling",
          sameFleet, rangeKm: range, relativeSpeedKmS: speed, dwellSeconds: dwell },
        rendezvous: reunion,
        prerequisites: { rangeKm: view.rules.dockRange ?? 1, relativeSpeedKmS: view.rules.dockSpeed ?? .1,
          continuousSeconds: required, sameLayer: true, liveOwnGroups: true },
        optimisticGeometryReadyAt: geometry ? view.time + Math.max(0, required - (dwell ?? 0)) : null,
        earliestTransferAt: transferred ? completedAt : associatedAt, earliestMergeAt: merged ? completedAt : null,
        association: paired && docking.status === "matched" ? "matched-only; following rendezvous leg did not join a local fleet" :
          merged ? "whole-source-merged; source ID cannot later transfer" : associatedAt !== null ? "local-fleet" : "not-forecast",
        nextRequestedBoundaryAt: boundaryAt,
        closestApproach: { ...(closest || { at: null, distanceKm: null, relativeSpeedKmS: null }),
          distanceGate: closest ? closest.distanceKm <= limits.distanceKm ? "met" : "not-met" : "unknown",
          speedGate: closest ? closest.relativeSpeedKmS <= limits.relativeSpeedKmS ? "met" : "not-met" : "unknown",
          limits, firstSampledMatchAt: match?.at ?? null, through,
          samples: samples.length, omittedSamples: path?.dockingHistoryOmitted ?? 0,
          basis: "Minimum retained rendezvous sample, not exact continuous CPA. Distance and relative speed share that epoch. Samples at/after either predicted surface impact are excluded; missing samples cannot prove no possible match." },
        transfer: { status: merged ? "whole-source-merged" : transferred ? "modules-transferred" :
          request.kind === "dock" ? "queued" : associatedAt !== null ? "predicted-associated" : "not-forecast",
          associationAt: associatedAt, nextRequestedBoundaryAt: transferBoundaryAt,
          boundaryWithinForecast: transferBoundaryAt === null || !forecast ? null : transferBoundaryAt <= forecast.end,
          beforePredictedImpact: transferBoundaryAt !== null && surfaceImpactAt !== null ? transferBoundaryAt < surfaceImpactAt : null,
          requires: "Same-layer live own hulls, ≤1 km and ≤0.1 km/s continuously for the configured coupling dwell." },
        survival: { scope: "Own public-surface forecast and delivered CV threat envelopes; combat/hardware survival unknown",
          threatExposureScope: "Full own preview path through each exposureThrough; not a combat-survival probability.",
          hulls: survival, missingHullForecasts: [source.id, target.id].filter(id => !survival.some(row => row.shipId === id)),
          opportunityThrough: through, combatSurvival: "unknown" },
        forecastExposure: hazard,
        surfaceImpactAt,
        objectiveGeometryLosses: (forecast?.paths || []).filter(p => [source.id, target.id].includes(p.id ?? p.shipId))
          .filter(p => ctx.finite(p.captureApproach?.continuity?.firstLoss?.epoch))
          .map(p => ({ shipId: p.id ?? p.shipId, bodyId: p.captureApproach.bodyId,
            at: p.captureApproach.continuity.firstLoss.epoch,
            beforeAssociation: physicalAt === null ? null : p.captureApproach.continuity.firstLoss.epoch < physicalAt })),
        beatsExposure: physicalAt !== null && hazard ? physicalAt < hazard.at : null,
        boundaryTransferBeforeExposure: associatedAt !== null && hazard ? Math.max(view.time, boundaryAt, associatedAt) < hazard.at : null,
        through: forecast?.end ?? view.time,
        recovery: request.kind === "dock" ?
          "Dock completes the requested merge or module transfer after coupling. Preview both hulls through the maneuver and the receiver's departure." :
          "Use dock with selected module IDs to queue a partial transfer, or rendezvous to keep both ships separate without moving hardware.",
        basis: "Own hardware/navigation and integrated own preview only. Geometry ETA is an optimistic lower bound, not readiness. A requested boundary may interrupt earlier; exposure is not survival." });
    }
    return ctx.compactNumbers(rows);
  }
function publicSurfaceStatus(path) {
    const scan = path.surfaceAssessment, minimum = path.surfaceClearance;
    return { status: scan?.status ?? (path.collision ? "impact" : ctx.finite(minimum?.km) ? "clear-through-preview" : "unassessed"),
      through: scan?.through ?? (ctx.finite(minimum?.km) ? path.previewCoverage?.through ?? path.points?.at(-1)?.time ?? null : null),
      ...(scan?.windowEnd != null ? { windowEnd: scan.windowEnd } : {}),
      ...(scan?.hazard ? { hazard: scan.hazard } : {}),
      ...(minimum ? { km: minimum.km, at: minimum.at, bodyId: minimum.bodyId } : {}),
      scope: "Public surfaces through the stated epoch only; not arrival, combat protection or future clearance." };
  }
const freshLaserBand = (view, c) =>
    ["present", "weak"].includes(c.bands?.laser?.state) &&
    ctx.finite(c.bands.laser.epoch) && c.bands.laser.epoch <= view.time &&
    view.time - c.bands.laser.epoch <= 180 && ctx.finite(ctx.contactAge(view, c)) && ctx.contactAge(view, c) <= 180;
function strikeDefensiveExposure(view, path, terminal, gate) {
    const from = view.time, laserReferenceKm = view.rules.engagementRange ?? 2000;
    const horizon = ctx.finite(terminal?.armedAt) ? "arming" : ctx.finite(terminal?.startedAt) ? "terminal" :
      ctx.finite(gate?.at) ? "gate" : "none";
    if (horizon === "none") return { status: "no-horizon", horizon, from, through: null, laserReferenceKm,
      firstExposureAt: null, firstPossibleExposureAt: null, unassessedSeconds: null };
    const through = horizon === "arming" ? terminal.armedAt : horizon === "terminal" ? terminal.startedAt : gate.at;
    const contacts = view.contacts.filter(c => !c.suspect && freshLaserBand(view, c) &&
      (c.stateEpoch ?? c.epoch ?? ctx.measurementEpoch(c)) <= from);
    const exposure = routeExposure({ ...view, contacts }, path, 0, {
      through: Math.min(through, path.surfaceAssessment?.through ?? Infinity), requestedThrough: through,
      exactTimes: true, // Rounding could turn a future crossing into planning-start inclusion.
    });
    const laser = exposure?.deliveredThreats.laser;
    const known = laser?.rangedHypotheses > 0, uncertain = laser?.maxPossibleSeconds === null;
    const withinClock = at => ctx.finite(at) && at >= from && at <= through ? at : null;
    const firstPossibleExposureAt = withinClock(laser?.firstPossibleExposureAt);
    const unassessedSeconds = !known || uncertain || laser.bearingOnlyHypotheses ? through - from :
      Math.min(through, Math.max(from, exposure.start)) - from +
      exposure.unassessedWithinSeconds + exposure.unassessedAfterSeconds;
    return { status: firstPossibleExposureAt !== null ? "conditional-crossing" :
      !known ? "unknown-no-ranged-laser" : uncertain ? "unknown-uncertainty" : "outside-sampled-envelope",
      horizon, from, through, laserReferenceKm, firstExposureAt: withinClock(exposure?.firstInsideAt),
      firstPossibleExposureAt, unassessedSeconds };
  }
function preArmExposure(view, ship, path, armedAt) {
    const points = path?.points?.length ? path.points : [{ ...ctx.pick(ship, ["x", "y", "vx", "vy", "layer"]), time: view.time, segment: 0 }];
    const start = points[0].time, end = points.at(-1).time;
    const local = ctx.engagementContacts(view, ship, true).filter(c => freshLaserBand(view, c));
    const through = ctx.finite(armedAt) ? Math.max(start, Math.min(end, armedAt)) : end;
    const exposure = routeExposure({ ...view, contacts: local }, { ...path, id: ship.id, points }, 0, { through });
    const known = exposure?.rangedHypotheses ?? 0;
    const noInterval = ctx.finite(armedAt) && armedAt <= start;
    return { status: noInterval ? "already-armed-at-start" :
      !known ? "unknown-no-delivered-ranged-laser" : path ? "conditional-pre-arm-exposure" : "current-geometry-only",
      laserReferenceKm: view.rules.engagementRange ?? 2000, rangedHypotheses: known,
      bearingOnlyHypotheses: exposure?.deliveredThreats?.laser.bearingOnlyHypotheses ?? 0,
      from: start, through: exposure?.through ?? through, firstExposureAt: noInterval ? null : exposure?.firstInsideAt ?? null,
      firstPossibleExposureAt: noInterval ? null : exposure?.deliveredThreats?.laser.firstPossibleExposureAt ?? null,
      seconds: noInterval ? 0 : known ? exposure.anyContactExposedSeconds : null,
      possibleSeconds: noInterval ? 0 : known ? exposure.anyContactPossibleExposedSeconds : null,
      unassessedSeconds: exposure?.unassessedWithinSeconds ?? null,
      basis: "Only this hull's delivered fresh laser-band hypotheses; CV/3sigma public reference envelopes. Unknown emitters, future range updates, manoeuvres, cover, firing and damage unpredicted." };
  }
function terminalReadiness(view, ship, command = {}, path = null, commandFlightSource = "proposed") {
    const replacement = command.groups?.findLast(g => g.shipIds?.includes(ship.id) && g.flight)?.flight;
    const authored = replacement || ship.flight;
    const legs = authored?.mode === "sequence" ? authored.legs : [authored];
    const stagedCoast = authored?.mode === "strike" && authored.coastSeconds !== undefined;
    const index = path?.strikeForecast?.legIndex ?? (authored?.mode === "sequence" ? legs.findIndex(l => l?.mode === "strike") :
      stagedCoast ? 1 : 0);
    const flight = stagedCoast ? authored : legs[index];
    if (flight?.mode !== "strike") return null;
    const dynamic = ["gate", "nearest-contact"].includes(flight.contactId);
    const binding = path?.targetBindings?.find(b => b.legIndex === index && b.selector === flight.contactId) ||
      (!replacement &&
        ship.flightProgress?.targetBinding?.legIndex === index ? ship.flightProgress.targetBinding : null);
    const requestedId = dynamic ? binding?.contactId : flight.cargoId || flight.contactId;
    const contact = requestedId && ctx.canonicalContact(view, requestedId, ship.id);
    const observedAt = contact ? ctx.measurementEpoch(contact) : null;
    const age = contact ? ctx.contactAge(view, contact) : null;
    const ranged = contact && ["track", "cargo"].includes(contact.kind) &&
      [contact.x, contact.y, contact.vx, contact.vy, contact.stateEpoch ?? contact.epoch].every(ctx.finite) &&
      ctx.finite(age) && age >= 0 && age <= 180 && (contact.stateEpoch ?? contact.epoch) <= view.time && (contact.layer ?? 0) === (ship.layer ?? 0);
    const sigma = contact?.kind !== "bearing" ?
      deps.Commands.strikePositionSigma(contact, view.time, view.rules.sensing?.assumedAcceleration) : null;
    const limit = flight.fuseMaxSigma ?? null, ageLimit = flight.fuseMaxAge ?? null, qualityLimit = limit ?? view.rules.blastRadius ?? 12;
    const execution = ship.interceptPlan?.execution, retained = execution?.arming;
    const standingLeg = !replacement && ctx.active(ship).mode === "strike" &&
      (authored?.mode !== "sequence" || index === (ship.flightProgress?.index ?? 0));
    const pass = path ? path.strikeForecast?.estimatedPass ?? null :
      standingLeg ? ctx.passOf(execution, view.rules.blastRadius ?? 12) : null;
    const retainedArmAt = standingLeg && !["complete", "failed"].includes(ship.flightProgress?.status) &&
      !execution?.terminalReason && retained?.shipId === ship.id && ctx.finite(retained.armedAt) && retained.armedAt <= view.time ?
      retained.armedAt : null;
    const forecastArmedAt = path?.strikeForecast?.armedAt ?? null;
    const preArm = preArmExposure(view, ship, path, forecastArmedAt ?? retainedArmAt);
    const terrain = path?.mandatorySafety || (ctx.isSurfaceImpact(path?.failure?.code) ? {
      status: "impact", at: path.failure.time, bodyId: path.failure.bodyId } : null);
    const support = [];
    for (const sensorHull of view.own.filter(s => s.alive !== false)) {
      const local = ctx.canonicalContact(view, requestedId, sensorHull.id) ||
        view.contacts.filter(c => (c.ownerId ?? c.receiverId) === sensorHull.id && !c.mergedInto && !c.supersededBy &&
          contact && (c.observationId && c.observationId === contact.observationId ||
            c.origin?.trackId && c.origin.trackId === contact.origin?.trackId)).sort((a, b) => ctx.contactAge(view, a) - ctx.contactAge(view, b))[0];
      if (!local || (local.layer ?? 0) !== (sensorHull.layer ?? 0) ||
        (local.deliveredAt ?? local.epoch) > view.time || ctx.measurementEpoch(local) > view.time ||
        (local.stateEpoch ?? local.epoch) > view.time) continue;
      const bearing = ctx.cueDirection(view, sensorHull, local);
      for (const aperture of ctx.sensorApertures(view, sensorHull, command)) {
        const half = ctx.finite(bearing?.sigma) ? bearing.sigma : Math.PI;
        support.push({ shipId: sensorHull.id, moduleId: aperture.moduleId, localId: local.id,
          current: { mode: aperture.mode, status: aperture.status, headingRad: aperture.heading ?? null, widthRad: aperture.width },
          proposed: { mode: "track", targetId: local.id, active: true, headingRad: bearing?.bearing ?? null,
            widthRad: Math.min(2 * Math.PI, Math.max(Math.PI / 4, 2 * half + .05)) },
          requiredReturn: { kind: "ranged", maxAgeSeconds: ageLimit ?? 180, recommendedMaxAgeSeconds: Math.min(30, ageLimit ?? 180), sigmaKmAtTrigger: qualityLimit,
            delivery: sensorHull.id === ship.id ? "own receiver" : `relay must reach ${ship.id}; picket receipt alone cannot commit it` } });
      }
    }
    const reasons = [];
    const hardware = (ship.inventory || []).filter(m => m.hp > 0);
    const capability = { drives: hardware.filter(m => m.type === "drive").length,
      payloads: hardware.filter(m => m.type === "warhead").length };
    capability.status = !capability.drives ? "no-live-propulsion" : !capability.payloads ? "no-live-payload" : "hardware-present";
    if (!capability.drives) reasons.push("propulsion-lost");
    if (!capability.payloads) reasons.push("payload-hardware-lost");
    const executionFailure = path?.failure ?? (!replacement ? ship.flightProgress?.failure : null);
    if (!ranged) reasons.push(contact?.kind === "bearing" ? "bearing-only" : contact ? "stale-or-unusable-range" : "not-delivered-on-interceptor");
    if (ageLimit !== null && !(ctx.finite(age) && age >= 0 && age <= ageLimit)) reasons.push("fuse-withheld-age");
    if (sigma === null || sigma > qualityLimit) reasons.push("uncertain-terminal-effect");
    if (terrain) reasons.push("terrain-safety-diversion-or-impact");
    if (preArm.firstExposureAt !== null || preArm.possibleSeconds > 0) reasons.push("laser-envelope-before-arming");
    const row = ctx.compactNumbers({ shipId: ship.id, legIndex: authored?.mode === "sequence" ? index : null,
      flightSource: replacement ? commandFlightSource : "standing", ...(path ? { assessment: "forecast" } : {}),
      ...(dynamic ? { targetBinding: binding || { selector: flight.contactId, status: "waiting-for-receiver-range" } } : {}),
      requestedId, localId: contact?.id ?? null, status: reasons.length ? "conditional-risk" : "conditional-range-guidance",
      capability, ...(executionFailure ? { executionFailure: ctx.pick(executionFailure, ["code", "time", "legIndex", "terminalReason"]) } : {}),
      reasons, evidence: { kind: contact?.kind ?? null, ageSeconds: age, maxAgeSeconds: 180,
        positionSigmaKm: sigma, fuseMaxSigmaKm: limit, effectSigmaReferenceKm: qualityLimit,
        ...(ageLimit !== null ? { fuseMaxAgeSeconds: ageLimit,
          ageGate: ctx.finite(age) && age >= 0 && age <= ageLimit ? "currently-within-limit" : "withheld-if-unchanged" } : {}),
        predictiveGate: limit === null ? "not-configured" : sigma !== null && sigma <= limit ? "currently-within-limit" : "withheld-if-unchanged" },
      targetEvidence: {
        bands: Object.entries(contact?.bands || {}).filter(([, b]) => ["present", "weak"].includes(b?.state) &&
          ctx.finite(b.epoch) && b.epoch <= view.time).map(([band, b]) => ({
            band, state: b.state, confidence: b.confidence ?? null, ageSeconds: view.time - b.epoch })),
        ownOriginReceiver: view.own.some(s => s.id === contact?.origin?.observerId) ? contact.origin.observerId : null,
        ownEstimateReceiver: view.own.some(s => s.id === contact?.estimateReceiverId) ? contact.estimateReceiverId : null,
        meaning: "Delivered hypothesis and aged bands, not an authenticated payload or opposing hull identity." },
      arming: { mode: flight.arm ?? "terminal", armRangeKm: flight.armRange ?? 100, forecastArmedAt,
        timeToLatchSeconds: ctx.finite(forecastArmedAt) ? Math.max(0, forecastArmedAt - view.time) : null,
        strikeStartedAt: path?.strikeForecast?.startedAt ?? null,
        status: ctx.finite(forecastArmedAt) ? "forecast-latch" : retainedArmAt !== null ? "own-latch-retained" :
          path ? "no-latch-within-assessed-preview" : "not-forecast",
        condition: (flight.arm ?? "terminal") === "immediate" ? "0.5s after THIS strike starts; no range needed to arm" :
          "THIS hull's fresh delivered ranged target within armRange; predictive age/sigma gates do not prevent arming" },
      preArmExposure: preArm,
      closestEstimate: path?.strikeForecast?.closestEstimate ? { ...path.strikeForecast.closestEstimate } : null,
      rangeAssessedThrough: path?.strikeForecast?.rangeAssessedThrough ?? null,
      estimatedPass: pass, firstWithheldPass: path?.strikeForecast?.firstWithheldPass ?? null,
      terrain: terrain ? ctx.pick(terrain, ["status", "at", "bodyId", "forecast", "diversion", "objectiveCost"]) :
        { status: path ? "no-diversion-predicted-through-preview" : "not-forecast", through: path?.points?.at(-1)?.time ?? view.time },
      rangingSupport: { rows: support, total: support.length, omitted: 0,
        qualification: "Fresh active range must reach the interceptor, with propagated sigma below the chosen effect limit. Suggested aperture covers delivered uncertainty only; echo SNR, jam, occlusion, association and future motion can still prevent a return." },
      physicalTriggers: `Once armed, physical contact/proximity may detonate against another opposing return regardless of contactId or fuseMaxSigma${ageLimit !== null ? " or fuseMaxAge" : ""}. Prediction-only flight does not simulate those triggers; no confirmed interception or survival.`,
      recovery: "Preview a surface-clear staging leg and fresh ranging before strike. Use existing coast.until for a receiver-local range gate, armRange/arm to choose commitment, and fuseMaxSigma only for predictive sigma withholding. Ranging/support suggestions issue no orders." });
    row.evidence.observedAt = ctx.finite(observedAt) ? observedAt : null;
    if (retainedArmAt !== null) row.arming.armedAt = retainedArmAt;
    return row;
  }
function terminalWarning(row) {
    const unavailable = row.capability?.status !== "hardware-present";
    const label = { standing: "Standing strike", draft: "Draft strike (unsealed)",
      "sealed-pending": "Sealed pending strike (not installed)", proposed: "Proposed strike (not installed)" }[row.flightSource];
    const preArmRisk = !unavailable && row.reasons.includes("laser-envelope-before-arming") ?
      row.preArmExposure.status === "current-geometry-only" ?
        ` UNARMED LASER EXPOSURE: current position inside delivered ${row.preArmExposure.laserReferenceKm}km reference; duration/latch unforecast.` :
        ` UNARMED LASER EXPOSURE: ${row.preArmExposure.seconds ?? "unknown"}s nominal / ${row.preArmExposure.possibleSeconds ?? "unknown"}s possible within delivered ${row.preArmExposure.laserReferenceKm}km reference before ${row.arming.forecastArmedAt === null ? "any forecast latch" : `arming t=${row.arming.forecastArmedAt}`}.` : "";
    return { code: "STRIKE_TERMINAL_RISK", shipId: row.shipId, contactId: row.requestedId, flightSource: row.flightSource,
      message: `${label} ${row.localId ?? row.requestedId}: ${unavailable ?
        `UNAVAILABLE: ${row.capability.drives} live drives, ${row.capability.payloads} live payload modules${row.executionFailure ? `; ended ${row.executionFailure.terminalReason ?? row.executionFailure.code} at t=${row.executionFailure.time}` : ""}. ` : ""}age ${row.evidence.ageSeconds ?? "unknown"}s${row.evidence.fuseMaxAgeSeconds !== undefined ? ` vs ${row.evidence.fuseMaxAgeSeconds}s limit` : ""}; sigma ${row.evidence.positionSigmaKm ?? "unknown"}km vs ${row.evidence.fuseMaxSigmaKm ?? "unconfigured"} predictive gate.${unavailable ? " New arming settings cannot restore missing hardware." : " Physical proximity can detonate despite predictive withholding."}${preArmRisk}`,
      recovery: unavailable ? "Keep coast or choose an available non-strike task; preview an explicit reconfiguration if replacement hardware is available. A failed strike does not resume or inherit arming automatically." :
        (preArmRisk ? "Preview faster terminal, arm:'immediate' (earlier commitment), escort/jammer screen or another axis; none guarantees survival. " : "") +
        (row.flightSource === "standing" ? "Inspect flight full for receiver-local ranging support; " : "") +
        "preview_draft checks public surface diversion and estimated arming/pass, not execution." };
  }
function compactReadiness(row) {
    return row ? { ...ctx.pick(row, ["shipId", "targetId", "kind", "status", "reasons", "current", "earliestTransferAt", "earliestMergeAt",
      "association", "moduleIds", "nextRequestedBoundaryAt", "forecastExposure", "surfaceImpactAt", "beatsExposure", "boundaryTransferBeforeExposure",
      "closestApproach", "transfer", "survival", "rendezvous", "objectiveGeometryLosses", "chain", "flightSource", "assessment"]),
      ...(row.evidence ? { evidence: row.evidence, arming: row.arming, preArmExposure: row.preArmExposure,
        closestEstimate: row.closestEstimate, rangeAssessedThrough: row.rangeAssessedThrough, terrain: ctx.pick(row.terrain, ["status", "at", "bodyId"]),
        targetEvidence: { ...ctx.pick(row.targetEvidence, ["ownOriginReceiver", "ownEstimateReceiver"]),
          bands: row.targetEvidence.bands.slice(0, 4), omittedBands: Math.max(0, row.targetEvidence.bands.length - 4) },
        estimatedPass: row.estimatedPass ? ctx.pick(row.estimatedPass, ["estimatedClosestApproachAt", "estimatedMissKm", "positionSigmaKm", "fuseMaxSigmaKm", "fuseMaxAgeSeconds", "fuseWithheld", "fuseQuality"]) : null,
        firstWithheldPass: row.firstWithheldPass ? ctx.pick(row.firstWithheldPass, ["estimatedClosestApproachAt", "estimatedMissKm", "positionSigmaKm", "fuseMaxSigmaKm", "fuseMaxAgeSeconds", "fuseQuality"]) : null,
        rangingSupport: { rows: row.rangingSupport.rows.slice(0, 1), total: row.rangingSupport.total,
          omitted: Math.max(0, row.rangingSupport.total - 1) } } : {}),
      ...(row.physicalTriggers ? { physicalTriggers: `Armed physical proximity/contact bypasses predictive sigma${row.evidence?.fuseMaxAgeSeconds !== undefined ? "/age" : ""} and target-ID gates; not simulated here.` } : {}),
      detail: "inspect flight full; inspect_preview by ship ID for readiness, sensors and physical-trigger caveats" } : null;
  }
function payloadEmissionSummary(view, ship, segments, bodyAt) {
    const law = deps.Spectral.LAW;
    const modules = (ship.inventory || []).filter(m => m.hp > 0 && !m.payloadId);
    const local = ctx.engagementContacts(view, ship).sort((a, b) => ctx.measurementEpoch(b) - ctx.measurementEpoch(a));
    const threats = local.slice(0, 2);
    const concealers = modules.filter(m => m.type === "deceiver").map(m => ({
      moduleId: m.id, ...deps.Commands.moduleSettings(ship, m),
    })).filter(s => s.effect === "conceal" && ["fixed", "track"].includes(s.mode) &&
      (!s.signalTargetId || s.signalTargetId === "self" || s.signalTargetId === ship.id));
    const endpoint = (point, task) => {
      const current = { ...view, time: point.time }, pose = { ...ship, ...point };
      const cue = task.mode === "track" ? ctx.canonicalContact(view, task.targetId, ship.id) : null;
      const body = task.mode === "track" && view.bodies?.find(b => b.id === task.targetId);
      const publicPose = body && point.layer === 0 && bodyAt?.(body.id, point.time);
      const cueAge = cue ? ctx.contactAge(current, cue) : null;
      const heading = task.mode === "fixed" ? task.heading : publicPose ?
        Math.atan2(publicPose.y - pose.y, publicPose.x - pose.x) :
        cue?.kind === "track" && cueAge !== null && cueAge <= 180 && (cue.layer ?? 0) === point.layer ?
          ctx.contactDirection(current, pose, cue)?.bearing : null;
      const schedule = task.schedule ?? { period: 2, duty: 1, phase: 0 };
      const active = schedule.duty === 1 || schedule.duty > 0 &&
        ((point.time - schedule.phase) % schedule.period + schedule.period) % schedule.period < schedule.period * schedule.duty - 1e-9;
      return { at: point.time, active, headingRad: heading ?? null, cueId: task.targetId ?? null,
        cueAgeSeconds: cueAge, rows: threats.map(c => {
          const age = ctx.contactAge(current, c), direction = c.kind === "track" && age !== null && age <= 180 &&
            (c.layer ?? 0) === point.layer ? ctx.contactDirection(current, pose, c) : null;
          const angle = ctx.finite(heading) && direction ?
            Math.abs(Math.atan2(Math.sin(direction.bearing - heading), Math.cos(direction.bearing - heading))) : null;
          return { contactId: c.id, originalEvidenceAgeSeconds: age, bearingRad: direction?.bearing ?? null,
            halfAngle3SigmaRad: direction?.sigma ?? null,
            coverage: !active ? "inactive" : angle === null || !ctx.finite(direction?.sigma) ? "unknown" : task.width >= 2 * Math.PI ?
              "within" : angle - direction.sigma > task.width / 2 ? "outside" :
                angle + direction.sigma <= task.width / 2 ? "within" : "partial" };
        }) };
    };
    const bandRows = deps.Spectral.BANDS.flatMap(band => {
      const hardware = modules.filter(m => m.type === band);
      if (!hardware.length) return [];
      const enabled = hardware.some(m => {
        const s = deps.Commands.moduleSettings(ship, m);
        if (s.schedule?.duty === 0) return false;
        return band === "sensor" ? s.mode !== "off" && s.active :
          ["laser", "shield"].includes(band) ? s.enabled :
            band === "deceiver" ? ["fixed", "track"].includes(s.mode) : false;
      });
      return [{ band, modules: hardware.length, coldSignature: hardware.length * deps.Spectral.LAW.coldSignature,
        activity: enabled ? "configured-activity; duty/eligibility-dependent" : "cold-baseline" }];
    });
    const sensing = view.rules.sensing || {}, minSNR = sensing.minSNR ?? .08, signalScale = sensing.signalScale ?? 2000000;
    const bodyId = (ship.flight?.mode === "sequence" ? ship.flight.legs : [ship.flight])
      .map(leg => leg?.bodyId ?? leg?.until?.bodyId).find(Boolean) ??
      concealers.find(task => view.bodies.some(b => b.id === task.targetId))?.targetId;
    const ranged = local.filter(c => c.kind === "track" &&
      ctx.finite(ctx.contactAge(view, c)) && ctx.contactAge(view, c) <= 180).slice(0, 4);
    const receivers = ranged.map(c => ({ id: c.id, basis: "delivered enemy CV estimate; sensor hardware/pointing assumed",
      pose: at => ({ x: c.x + (c.vx ?? 0) * (at - (c.stateEpoch ?? c.epoch)),
        y: c.y + (c.vy ?? 0) * (at - (c.stateEpoch ?? c.epoch)), layer: c.layer ?? 0 }) }));
    if (!receivers.length && bodyId && bodyAt) receivers.push({ id: bodyId,
      basis: "hypothetical receiver at public objective; occupancy unknown",
      pose: at => ({ ...bodyAt(bodyId, at), layer: 0 }) });
    const detection = segment => {
      const active = setting => setting.schedule?.duty !== 0;
      const systems = modules.map(m => ({ type: m.type, ...deps.Commands.moduleSettings(ship, m) }));
      const sensor = systems.filter(s => s.type === "sensor" && s.mode !== "off" && s.active && active(s));
      const jam = systems.filter(s => s.type === "deceiver" && s.effect === "jam" && ["fixed", "track"].includes(s.mode) && active(s));
      const amplitude = modules.length * deps.Spectral.LAW.coldSignature +
        modules.filter(m => m.type === "drive").length * (segment.thrustOnSeconds ? deps.Spectral.LAW.activity.driveWarm : 0) +
        sensor.length * deps.Spectral.LAW.activity.activeSensor + jam.length * deps.Spectral.LAW.activity.jam +
        systems.filter(s => s.type === "deceiver" && ["fixed", "track"].includes(s.mode) && active(s)).length * deps.Spectral.LAW.activity.deceiverTasked +
        systems.filter(s => s.type === "laser" && s.enabled).length * deps.Spectral.LAW.activity.laserEnabled +
        systems.filter(s => s.type === "shield" && s.enabled).length * deps.Spectral.LAW.activity.shieldRaised;
      const wide = Math.sqrt(amplitude * signalScale / minSNR), cued = wide * Math.sqrt(8);
      const concealedRange = (point, receiver) => {
        const target = receiver.pose(point.time);
        if (![target?.x, target?.y].every(ctx.finite) || target.layer !== point.layer) return null;
        const bearing = Math.atan2(target.y - point.y, target.x - point.x), loads = {};
        {
          const bases = new Float64Array(deps.Spectral.BAND_COUNT);
          for (const setting of systems) {
            const b = deps.Spectral.bandOf(setting.type);
            if (b < 0) continue;
            bases[b] += law.coldSignature +
              (setting.type === "drive" && segment.thrustOnSeconds ? law.activity.driveWarm : 0) +
              (setting.type === "shield" && setting.enabled && active(setting) ? law.activity.shieldRaised : 0) +
              (setting.type === "laser" && setting.enabled ? law.activity.laserEnabled : 0) +
              (setting.type === "deceiver" && setting.effect !== "none" && active(setting) ? law.activity.deceiverTasked : 0);
          }
          const windows = tasks => tasks.map(task => {
            const state = endpoint(point, task);
            return { ...task, heading: state.headingRad, active: state.active && ctx.finite(state.headingRad), count: 1 };
          }).filter(task => task.active);
          const tasks = windows(concealers), sensors = windows(sensor.map(task => task.mode === "auto" ?
            { ...task, mode: task.targetId ? "track" : "fixed" } : task));
          deps.Spectral.allocateGroups(deps.Spectral.workspace(), bases, sensors, tasks, ship.id, sensing.sensorPower ?? 10, law);
          const field = deps.Spectral.fieldTarget();
          const covers = task => Math.abs(Math.atan2(Math.sin(bearing - task.heading), Math.cos(bearing - task.heading))) <= task.width / 2;
          for (const task of tasks) if (covers(task)) deps.Spectral.addConcealTask(field, task, law);
          for (const sensor of sensors) if (covers(sensor)) bases[deps.Spectral.BAND.sensor] += deps.Spectral.activeEmission(sensor.width, sensing.sensorPower ?? 10);
          deps.Spectral.finishTarget(field, 2 * Math.PI, law);
          let transmitted = field.projected;
          for (let b = 0; b < bases.length; b++) transmitted += bases[b] * (field.T?.[b] ?? 1);
          for (const task of windows(jam)) if (covers(task)) transmitted += deps.Spectral.jamEmission(1, task.width);
          return Math.sqrt(transmitted * signalScale / minSNR);
        }
        for (const task of concealers) {
          const state = endpoint(point, task);
          if (!state.active || !ctx.finite(state.headingRad) ||
            Math.abs(Math.atan2(Math.sin(bearing - state.headingRad), Math.cos(bearing - state.headingRad))) > task.width / 2) continue;
          const bands = task.concealBands ?? deps.Spectral.LAW.defaultConceal;
          for (const band of bands) loads[band] = (loads[band] || 0) +
            deps.Spectral.taskLoad(1, task.width, bands.length + (task.projectBands?.length ?? 0));
        }
        let transmitted = jam.length * deps.Spectral.LAW.activity.jam;
        for (const band of bandRows) {
          const activity = band.band === "drive" ? segment.thrustOnSeconds ? deps.Spectral.LAW.activity.driveWarm : 0 :
            band.band === "sensor" ? sensor.length / band.modules * deps.Spectral.LAW.activity.activeSensor :
            band.band === "deceiver" ? systems.filter(s => s.type === "deceiver" && ["fixed", "track"].includes(s.mode) && active(s)).length /
              band.modules * deps.Spectral.LAW.activity.deceiverTasked :
              band.band === "laser" || band.band === "shield" ? systems.filter(s => s.type === band.band && s.enabled).length /
                band.modules * (band.band === "laser" ? deps.Spectral.LAW.activity.laserEnabled : deps.Spectral.LAW.activity.shieldRaised) : 0;
          transmitted += (band.coldSignature + band.modules * activity) * deps.Spectral.transmission(loads[band.band] || 0, 2 * Math.PI);
        }
        return Math.sqrt(transmitted * signalScale / minSNR);
      };
      let first = null;
      for (const receiver of receivers) {
        const a = receiver.pose(segment.from.time), b = receiver.pose(segment.through.time);
        if (![a?.x, a?.y, b?.x, b?.y].every(ctx.finite) || a.layer !== segment.from.layer || b.layer !== segment.through.layer) continue;
        const x = segment.from.x - a.x, y = segment.from.y - a.y;
        const dx = segment.through.x - b.x - x, dy = segment.through.y - b.y - y;
        const A = dx * dx + dy * dy, B = 2 * (x * dx + y * dy), C = x * x + y * y - wide * wide;
        const discriminant = B * B - 4 * A * C;
        const f = C <= 0 ? 0 : A > 0 && discriminant >= 0 ? (-B - Math.sqrt(discriminant)) / (2 * A) : null;
        if (f === null || f < 0 || f > 1) continue;
        const at = segment.from.time + f * (segment.through.time - segment.from.time);
        if (!first || at < first.at) first = { at, distanceKm: Math.hypot(x + f * dx, y + f * dy),
          receiverId: receiver.id, model: "wideOneSensor; unconcealed thermal reference; endpoint-chord entry", basis: receiver.basis };
      }
      return { from: segment.from.time, through: segment.through.time, thrust: segment.thrustOnSeconds > 0 ? "on" : "off",
        configuredActiveSensorModules: sensor.length, configuredJammerModules: jam.length,
        duty: "Configured activity; authored schedules may contain gaps. Reference envelope uses continuous peak activity.",
        passiveRangeKm: { wideOneSensor: wide, cuedOneSensor: cued },
        concealedWideEndpointKm: receivers.map(r => ({ receiverId: r.id,
          from: concealedRange(segment.from, r), through: concealedRange(segment.through, r) })),
        activeRangeKm: { wideOneSensor: deps.Spectral.activeRange({ crossSection: modules.length * deps.Spectral.LAW.moduleCrossSection,
          txWidth: 2 * Math.PI, signalScale, minSNR }), cuedOneSensor: deps.Spectral.activeRange({
          crossSection: modules.length * deps.Spectral.LAW.moduleCrossSection, txWidth: 2 * Math.PI / 8, signalScale, minSNR }) },
        conditionalFirstDetection: first, burnsInsideAssumedEnvelope: !!first && segment.thrustOnSeconds > 0,
        ...(({ jamCeiling: law.jamCeiling })),
        assumptions: "Public mean-SNR threshold; one continuous receiver, thermal noise. First entry uses unconcealed peak activity, not a promised detection. Concealed radii assess endpoints only; duty gaps/uncertainty remain unassessed. Active ranges assume monostatic illumination. Unknown enemy count, pointing, duty, jam and manoeuvres change these envelopes; transients unassessed." };
    };
    const burnKey = segment => `${segment.legIndex}:${segment.mode}`, burns = new Map(), warned = new Set();
    for (const segment of segments) burns.set(burnKey(segment), (burns.get(burnKey(segment)) || 0) + segment.thrustOnSeconds);
    const poweredWarning = segment => {
      const key = burnKey(segment), seconds = burns.get(key);
      if (!modules.some(m => m.type === "warhead") || warned.has(key) || !segment.thrustOnSeconds || seconds < 30 ||
        !["orbit", "rendezvous", "station", "waypoint", "capture", "strike"].includes(segment.mode)) return {};
      warned.add(key);
      return { exposureWarning: {
          code: "POWERED_PAYLOAD_APPROACH", shipId: ship.id, legIndex: segment.legIndex, mode: segment.mode,
          thrustOnSeconds: seconds,
          message: `Guided ${segment.mode}: drives burn for ${Math.round(seconds)}s across sampled intervals; warm drive-band passive detection risk. This is not a cold coast.`,
          evidence: threats.length ? "Delivered enemy hypotheses; detection depends on their unknown receiver hardware and geometry." :
            "Own thrust/public route only; enemy occupancy, sensing and detection range are unknown.",
          recovery: "Compare ballistic_aim's boost/coast proposal and the complete preview if planning a cold approach; no order is changed.",
        } };
    };
    const rows = segments.map(segment => ({ ...segment, detection: detection(segment), ...poweredWarning(segment),
      drive: segment.thrustOnSeconds === 0 ? "cold-drive; zero thrust" : segment.thrustOffSeconds === 0 ?
        "burning; warm drive band" : "mixed thrust; drive band warms during burns",
      ownBands: bandRows.map(row => row.band === "drive" ? { ...row,
        activity: segment.thrustOnSeconds > 0 ? "actual-forecast-thrust" : "cold-baseline" } : row),
      concealment: concealers.slice(0, 2).map(task => ({
        moduleId: task.moduleId, widthRad: task.width, gain: deps.Spectral.gain(task.width),
        ...(deps.Spectral.automatic(task) ? { allocation: task.allocation } :
          { bands: task.concealBands ?? law.defaultConceal }),
        schedule: task.schedule ?? { period: 2, duty: 1, phase: 0 },
        from: endpoint(segment.from, task), through: endpoint(segment.through, task),
      })),
    }));
    const unreachedLegs = (ship.flight?.mode === "sequence" ? ship.flight.legs : []).flatMap((leg, index) =>
      segments.some(segment => segment.legIndex === index) ? [] :
        [{ legIndex: index, mode: leg.mode, status: "not-reached; emissions and clearance unassessed" }]);
    const first = rows.map(r => r.detection.conditionalFirstDetection).filter(Boolean).sort((a, b) => a.at - b.at)[0] ?? null;
    return ctx.compactNumbers({ rows, total: rows.length, unreachedLegs, conditionalFirstDetection: first,
      receiverEvidence: ranged.map(c => ({ id: c.id, ageSeconds: ctx.contactAge(view, c),
        sensorBand: c.bands?.sensor ? ctx.pick(c.bands.sensor, ["state", "epoch", "confidence"]) : "unknown",
        sensorEvidence: "Delivered band evidence does not establish receiver count/aperture; public reference receiver used." })),
      earliestActualDetectionAt: null,
      omittedConcealers: Math.max(0, concealers.length - 2),
      omittedThreats: Math.max(0, local.length - threats.length),
      thrustOnSeconds: rows.reduce((n, r) => n + r.thrustOnSeconds, 0),
      coldDriveSeconds: rows.reduce((n, r) => n + r.thrustOffSeconds, 0),
      basis: "Actual integrated own thrust; v18 own cold hardware bands plus configured activity, not capture/detonation transients. Endpoint cones use this hull's delivered hypotheses and 3sigma uncertainty, not continuous coverage or detection. Stale/bearing-only/missing covariance stays unknown. No future measurements or enemy fits. Duty gaps/off-axis receivers remain exposed; active echoes cannot be concealed. Inspect module missions for omitted concealers." });
  }
function payloadApproach(view, preview, options, command = {}) {
    command ??= {};
    if (!view || !options) return null;
    if (!!options.bodyId === !!options.contactId) throw ctx.error("approach", "Choose one public bodyId or delivered contactId.");
    if (!Array.isArray(options.shipIds) || !options.shipIds.length || options.shipIds.length > 8)
      throw ctx.error("approach.shipIds", "Choose 1–8 own hull IDs.");
    const own = command.reconfigure?.length ? deps.Commands.projectTopology(view.own, command) : view.own;
    const body = options.bodyId && view.bodies.find(b => b.id === options.bodyId);
    const horizon = preview.horizon ?? preview.end - view.time,
      range = (options.rangeKm ?? 100) + (ctx.finite(body?.radius) ? body.radius : 0);
    const entry = (x, y, vx, vy, limit) => {
      const c = x * x + y * y - range * range, a = vx * vx + vy * vy, b = 2 * (x * vx + y * vy);
      if (c <= 0) return 0;
      const d = b * b - 4 * a * c;
      if (!(a > 0) || d < 0) return null;
      const t = (-b - Math.sqrt(d)) / (2 * a);
      return t >= 0 && t <= limit ? t : null;
    };
    const projectedView = own === view.own ? view : { ...view, own };
    const rows = options.shipIds.map(id => {
      const s = own.find(s => s.id === id && s.alive !== false);
      const resolution = options.contactId ? ctx.resolveReceiverContact(projectedView, options.contactId, id) : null;
      const target = options.bodyId ? body : resolution?.contact;
      const base = { shipId: id, targetId: options.bodyId || options.contactId, localId: options.contactId ? target?.id ?? null : null,
        ...(resolution?.reference ? { reference: resolution.reference } : {}) };
      if (!s || !target ||
          ![s.x, s.y, s.vx, s.vy, target.x, target.y, target.vx ?? 0, target.vy ?? 0, horizon].every(ctx.finite) ||
          options.contactId && (target.kind === "bearing" || !ctx.finite(ctx.measurementEpoch(target)) ||
            ctx.measurementEpoch(target) > view.time || !ctx.finite(target.deliveredAt) || target.deliveredAt > view.time))
        return { ...base, status: "unavailable", reason: "Own pose and public body or receiver-delivered ranged state required.",
          ...(resolution && !target ? ctx.referenceDetails(resolution) : {}) };
      const sameLayer = (target.layer ?? 0) === (s.layer ?? 0);
      const dt = options.bodyId ? 0 : view.time - (target.stateEpoch ?? target.epoch ?? ctx.measurementEpoch(target));
      const tx = target.x + (target.vx ?? 0) * dt, ty = target.y + (target.vy ?? 0) * dt;
      const rx = s.x - tx, ry = s.y - ty, vx = s.vx - (target.vx ?? 0), vy = s.vy - (target.vy ?? 0);
      const v2 = vx * vx + vy * vy, tca = v2 ? Math.max(0, Math.min(horizon, -(rx * vx + ry * vy) / v2)) : 0;
      const coast = sameLayer ? entry(rx, ry, vx, vy, horizon) : null;
      const path = preview.paths?.find(p => (p.id || p.shipId) === id), points = path?.points || [];
      const through = Math.min(preview.end ?? view.time + horizon, path?.failure?.time ?? Infinity, path?.collision?.time ?? Infinity);
      let routeAt = null, mode = null;
      for (let i = 0; i + 1 < points.length; i++) {
        const p = points[i], q = points[i + 1], span = q.time - p.time;
        if (!(span > 0) || p.time < view.time || p.time >= through || p.segment !== q.segment ||
            (p.layer ?? 0) !== (target.layer ?? 0) || p.layer !== q.layer ||
            ![p.x, p.y, q.x, q.y].every(ctx.finite)) continue;
        const px = p.x - tx - (target.vx ?? 0) * (p.time - view.time), py = p.y - ty - (target.vy ?? 0) * (p.time - view.time);
        const t = entry(px, py, (q.x - p.x) / span - (target.vx ?? 0), (q.y - p.y) / span - (target.vy ?? 0), Math.min(span, through - p.time));
        if (t !== null) { routeAt = p.time + t; mode = p.mode; break; }
      }
      return { ...base, status: "assessed", rangeKm: range,
        rangeBasis: ctx.finite(body?.radius) ? "public body radius + requested standoff" : "centre distance",
        evidenceAgeSeconds: options.bodyId ? null : ctx.contactAge(view, target),
        warheads: s.inventory?.filter(m => m.type === "warhead" && m.hp > 0).length ?? 0,
        coastReference: { entryAt: coast === null ? null : view.time + coast, closestAt: sameLayer ? view.time + tca : null,
          missKm: sameLayer ? Math.hypot(rx + vx * tca, ry + vy * tca) : null,
          relativeSpeedKmS: sameLayer ? Math.sqrt(v2) : null,
          ...(!sameLayer ? { status: "cross-layer-reference-unavailable" } : {}) },
        route: { entryAt: routeAt, propulsionAtEntry: mode, through },
        recovery: routeAt === null ? "Extend horizon or revise the approach; range entry is not an armed fuse opportunity." : null };
    });
    const spread = field => {
      const times = rows.map(r => r[field]?.entryAt), complete = times.every(ctx.finite);
      const seconds = complete ? Math.max(...times) - Math.min(...times) : null;
      return { assessed: times.filter(ctx.finite).length, total: rows.length, spreadSeconds: seconds,
        withinTolerance: seconds === null ? null : seconds <= (options.toleranceSeconds ?? 5) };
    };
    return ctx.compactNumbers({ rows, arrivalTogether: { toleranceSeconds: options.toleranceSeconds ?? 5,
      integratedRoute: spread("route"), coldCoastReference: spread("coastReference") },
      basis: "Selected own hulls, one public/alias target, original receiver evidence age. Body rangeKm means standoff above a known public radius, otherwise centre range. Cold-coast reference is constant relative velocity without gravity/impacts or new thrust; other system emissions remain. Use propulsionLoss for integrated ballistic coast/impacts. Route arrival interpolates retained continuous own samples against CV target/public current velocity. Range entry is not intercept/fuse eligibility; uncertainty, target maneuvers, body orbital curvature, enemy reactions and survival unpredicted. Unknown arrivals do not pass arrival-together." });
  }
function captureForecastReadiness(path) {
    const approach = path.captureApproach;
    if (!approach) return null;
    const geometry = approach.captureReady || approach.final;
    return { bodyId: approach.bodyId, eligibleAt: approach.captureReady?.epoch ?? null,
      assessedThrough: approach.assessedThrough ?? null,
      altitudeKm: geometry?.altitude ?? null, altitudeLimitKm: geometry?.altitudeLimit ?? null,
      speedResidualKmS: geometry?.captureSpeedResidual ?? null, speedLimitKmS: geometry?.speedLimit ?? null,
      bodyRelativeSpeedKmS: geometry?.relativeSpeed ?? null,
      relativeVelocity: geometry?.relativeVelocity ?? null, velocityFrame: "body-relative",
      geometryAt: geometry?.epoch ?? approach.assessedThrough ?? null,
      continuity: { metAtHorizon: approach.continuity?.met ?? null,
        firstLossAt: approach.continuity?.firstLoss?.epoch ?? null, regainedAt: approach.continuity?.regainedAt ?? null },
      qualification: "First geometry only; capture hardware, site evidence, continuous attendance and survival are separate." };
  }
function routeSafety(view, path, command = {}, clock = undefined, readiness = undefined) {
    const ship = view.own.find(s => s.id === (path.id ?? path.shipId));
    const authored = command.groups?.findLast(g => g.flight && g.shipIds?.includes(ship?.id))?.flight;
    const flight = authored ?? ship?.flight;
    const strikeStart = path.strikeForecast?.startedAt ?? (authored ? view.time : flight?.startedAt);
    const strikeCap = flight?.mode === "strike" ?
      ctx.finite(flight.fuseRadius) ? deps.Commands.strikeGuidanceCapSeconds(flight) : flight.timeout : null;
    const terminal = readiness === undefined ? path.terminalReadiness || (ship && terminalReadiness(view, ship, command, path)) : readiness;
    const capture = captureForecastReadiness(path), surface = publicSurfaceStatus(path);
    const exposure = path.exposure?.coverage === "all sampled route legs within preview; not pre-arrival-only" ? path.exposure :
      routeExposure(view, path, 0, { requestedThrough: path.previewCoverage?.through ?? path.points?.at(-1)?.time });
    return { shipId: ship?.id ?? path.id ?? path.shipId,
      clearance: ctx.pick(surface, ["status", "through", "km", "at", "bodyId", "hazard"]),
      effectiveness: { status: path.failure || path.collision ? "predicted-failure" :
        path.fallbacks?.length ? "fallback-original-goal-uncertified" :
          path.horizonLimited ? "horizon-limited-goals-unproven" : path.status ?? "unassessed",
        through: path.previewCoverage?.through ?? path.points?.at(-1)?.time ?? surface.through ?? null,
        ...(ctx.finite(strikeCap) ? { deadlineAt: ctx.finite(strikeStart) ? strikeStart + strikeCap : null } : {}),
        ...(path.failure || path.collision ? {
          failure: ctx.pick(path.failure || path.collision, ["code", "time", "legIndex", "terminalReason", "bodyId"]) } : {}),
        meaning: "Surface clearance does not certify timely goal completion, arming, protection or survival." },
      eligibility: capture ? ctx.pick(capture, ["eligibleAt", "altitudeKm", "altitudeLimitKm", "speedResidualKmS", "speedLimitKmS"]) :
        { status: "unassessed" },
      exposure: { status: exposure?.status ?? "unassessed",
        evidencedLaserHypotheses: exposure?.deliveredThreats?.laser?.rangedHypotheses ?? null,
        beforeArming: terminal ? ctx.pick(terminal.preArmExposure, ["status", "laserReferenceKm", "rangedHypotheses",
          "bearingOnlyHypotheses", "through", "firstExposureAt", "seconds", "possibleSeconds", "unassessedSeconds"]) : null },
      arming: terminal ? { ...terminal.arming, closestEstimate: terminal.closestEstimate ? { ...terminal.closestEstimate } : null,
        rangeAssessedThrough: terminal.rangeAssessedThrough } : { status: "not-a-payload-strike" },
      timing: objectiveTiming(clock === undefined ? ctx.objectiveClock(view) : clock, view, path),
      assumptions: "Public surfaces through stated epoch; uncontested own route, no enemy fire/future evidence/survival prediction." };
  }
function strikeRunout(issue, legIndex, boundaryAt) {
    const at = issue?.time ?? issue?.forecastEndEpochSeconds;
    return !!issue && issue.legIndex === legIndex && (!ctx.finite(at) || at >= boundaryAt) &&
      (issue.code === "GOAL_TIMEOUT" || issue.code === "STRIKE_TERMINATED" && issue.terminalReason === "timeout");
  }
function terminalDecision(path, row, leg, boundaryAt, blastRadiusKm, physicalFuse) {
    const strike = path.strikeForecast, initial = strike?.initial, arm = row.arming, exposure = row.preArmExposure;
    const sample = strike?.armingSample, pass = strike?.nominalPass;
    const execution = path.intercept?.execution;
    const fixedRadius = leg?.mode === "strike" && ctx.finite(leg.fuseRadius);
    const physicalStrike = leg?.mode === "strike" && physicalFuse;
    const physicalFixed = fixedRadius && physicalFuse;
    const fallback = path.fallbacks?.find(f => f.fromLeg === row.legIndex);
    const pathIssue = path.failure && (path.failure.legIndex ?? 0) <= (row.legIndex ?? 0) ? path.failure : null;
    const issue = (physicalStrike && !strikeRunout(pathIssue, row.legIndex, boundaryAt) ? pathIssue : null) ??
      (physicalStrike || fixedRadius ? fallback?.failure : null) ?? pathIssue ?? fallback?.failure ?? (!path.failure ? row.executionFailure : null);
    const runout = physicalStrike && strikeRunout(issue, row.legIndex, boundaryAt);
    const timeout = runout || (!physicalStrike && fixedRadius && issue?.legIndex === row.legIndex &&
      (issue?.terminalReason === "timeout" || issue?.code === "GOAL_TIMEOUT"));
    const condition = issue?.condition ?? issue?.goal?.condition;
    const strikeStartedAt = physicalStrike && initial?.reasons?.includes("outside-active-strike") && !ctx.finite(strike.assessedThrough) ?
      null : arm.strikeStartedAt;
    const capSeconds = fixedRadius || physicalStrike ? deps.Commands.strikeGuidanceCapSeconds(leg) : null;
    const physicalRangeKm = strike?.estimatedPass?.requiresPhysicalHullWithinKm ?? (physicalStrike ? blastRadiusKm : null);
    const lastTrackWarning = arm.strikeStartedAt != null &&
      (execution?.arming?.startedAt ?? path.intercept?.startedAt) === arm.strikeStartedAt ? execution?.trackWarning : null;
    const powered = path.payloadEmissions?.rows?.find(r => r.legIndex === (row.legIndex ?? 0) && r.exposureWarning)?.exposureWarning;
    const unknownExposure = !exposure.rangedHypotheses || exposure.possibleSeconds === null ||
      exposure.bearingOnlyHypotheses > 0 || exposure.unassessedSeconds > 0;
    const crossing = exposure.firstPossibleExposureAt ?? exposure.firstExposureAt;
    return { legIndex: row.legIndex, localId: row.localId, blastRadiusKm,
      ...(!row.localId && row.requestedId ? { requestedId: row.requestedId } : {}),
      ...(fixedRadius ? { fuse: { mode: "fixed-radius", radiusKm: leg.fuseRadius,
        ...(physicalFixed ? { trigger: "armed-physical-contact-or-proximity" } : {}) } } : {}),
      ...(capSeconds !== null ? { guidanceLimit: ctx.compactNumbers({ effectiveCapSeconds: capSeconds,
          ...(ctx.finite(leg.timeout) ? { authoredTimeoutSeconds: leg.timeout } : {}),
          ...(ctx.finite(strikeStartedAt) ? { deadlineAt: strikeStartedAt + capSeconds } : {}) }) } : {}),
      evidence: { boundaryAt, ...ctx.pick(row.evidence, ["kind", "observedAt", "ageSeconds", "maxAgeSeconds",
        "positionSigmaKm", "fuseMaxSigmaKm", "fuseMaxAgeSeconds"]),
        range: row.reasons.includes("stale-or-unusable-range") ? "stale-or-unusable" :
          row.reasons.includes("not-delivered-on-interceptor") ? "not-delivered" :
          row.reasons.includes("bearing-only") ? "bearing-only" : "usable" },
      arming: ctx.compactNumbers({ ...ctx.pick(arm, ["mode", "armRangeKm", "strikeStartedAt", "forecastArmedAt"]),
        ...(physicalStrike ? { strikeStartedAt } : {}),
        status: strikeStartedAt == null && arm.forecastArmedAt == null ? "strike-not-reached-in-preview" : arm.status,
        sample: sample ? { status: "conditional", ...sample } : { status: "not-sampled" },
        assessedThrough: physicalStrike && !ctx.finite(strikeStartedAt) ? null : strike?.assessedThrough ?? initial?.at ?? null,
        ...(!physicalFixed ? { rangeAssessedThrough: row.rangeAssessedThrough,
          ...(row.closestEstimate ? { closestEstimate: { ...ctx.pick(row.closestEstimate, ["at", "rangeKm"]),
            ...(fixedRadius ? { basis: "held-delivered-estimate" } : {}) } } : {}) } : {}),
        ...(initial?.reasons?.length ? { entryConditions: { at: initial.at, reasons: initial.reasons,
          ageSeconds: initial.evidence?.ageSeconds ?? null, rangeKm: initial.arming?.rangeKm ?? null,
          ...(ctx.finite(initial.pass?.positionSigmaKm) ? { positionSigmaKm: initial.pass.positionSigmaKm } : {}) } } : {}),
        ...(lastTrackWarning ? { lastTrackWarning } : {}) }),
      ...(physicalFixed ? (ctx.finite(strikeStartedAt) && row.closestEstimate ? { heldTargetGeometry: ctx.compactNumbers({
        ...ctx.pick(row.closestEstimate, ["at", "rangeKm"]), assessedThrough: row.rangeAssessedThrough }) } : {}) :
        { nominalPass: fixedRadius ? { status: "not-applicable", reason: "fixed-radius" } :
          pass ? ctx.compactNumbers({ status: "conditional", ...pass }) : { status: "not-sampled" } }),
      ...(!physicalFixed && ctx.finite(physicalRangeKm) ? { physicalRangeKm } : {}),
      ...(issue ? { issue: { ...ctx.pick(issue, timeout ? ["code", "legIndex"] : ["code", "legIndex", "timeout"]),
        at: issue.time ?? issue.forecastEndEpochSeconds ?? null,
        ...(condition && !runout && !(physicalFixed && condition.startsWith("estimated fuse-range entrance")) ? { condition } : {}),
        ...(issue.terminalReason ? { terminalReason: issue.terminalReason } : {}),
        ...(runout ? { scope: "held-evidence-guidance" } : {}),
        ...((physicalStrike || fixedRadius) && fallback?.failure === issue ? { fallback: ctx.pick(fallback, ["toLeg", "at"]) } : {}) } } : {}),
      ...(!physicalFixed && row.firstWithheldPass?.fuseWithheld ? { firstWithheldPass: ctx.pick(row.firstWithheldPass.fuseWithheld,
        ["reason", "firstAt", "positionSigmaKm", "trackAgeSeconds"]) } : {}),
      preArmExposure: { status: exposure.status !== "conditional-pre-arm-exposure" ? exposure.status :
        crossing != null ? "conditional-crossing" : unknownExposure ? "unknown-coverage" : "outside-sampled-envelope",
        ...ctx.pick(exposure, ["through", "laserReferenceKm", "firstExposureAt", "firstPossibleExposureAt", "possibleSeconds"]),
        unknown: exposure.status !== "already-armed-at-start" &&
          unknownExposure },
      ...(powered ? { warning: ctx.pick(powered, ["code", "thrustOnSeconds"]) } : {}) };
  }
function coordinationSummary(view, preview, command = {}, { cursor = 0, limit = 8, shipId = null, terminalDecisions = false } = {}) {
    if (shipId && !(preview.paths || []).some(path => (path.id ?? path.shipId) === shipId))
      throw ctx.error("shipId", "Choose a hull from this retained forecast.", (preview.paths || []).map(p => p.id ?? p.shipId));
    const own = command?.reconfigure?.length ? deps.Commands.projectTopology(view.own, command) : view.own;
    const safetyView = { ...view, own }, clock = ctx.objectiveClock(safetyView);
    const terminalRows = terminalDecisions ? new Map() : null;
    const physicalFuse = terminalDecisions;
    const rows = (preview.paths || []).filter(path => !shipId || (path.id ?? path.shipId) === shipId).map(path => {
      const id = path.id || path.shipId, ship = own.find(s => s.id === id);
      const replacement = command.groups?.findLast(g => g.flight && g.shipIds?.includes(id))?.flight;
      const flight = replacement ?? ship?.flight;
      const legs = flight?.mode === "sequence" ? flight.legs : [flight];
      const slots = ship && ctx.captureSlots(safetyView, ship);
      const loaded = slots?.hardware?.some(m => m.hp > 0 && slots.occupied.has(m.id)) ?? false;
      const firstPoint = path.points?.[0];
      const legIndex = flight?.mode === "sequence" ? firstPoint?.legIndex ?? (replacement ? 0 : ship?.flightProgress?.index ?? 0) : 0;
      const leadWithActive = loaded || legIndex > 0;
      const activeMode = firstPoint?.mode ?? (replacement ? legs[legIndex]?.mode : ship && ctx.active(ship).mode) ?? "coast";
      const currentComplete = ["complete", "completed"].includes(ship?.flightProgress?.status);
      const completedCaptureLegs = (replacement ? [] : legs.slice(0, legIndex + Number(currentComplete))).flatMap((leg, index) =>
        leg?.mode === "capture" ? [{ legIndex: index, targetId: leg.bodyId ?? leg.cargoId ?? null }] : []);
      let goalIndex = -1;
      if (leadWithActive) goalIndex = legIndex;
      else for (let i = 0; i < legs.length; i++) if (["capture", "strike", "station", "waypoint", "intercept", "rendezvous", "orbit", "formation"].includes(legs[i]?.mode)) goalIndex = i;
      const goal = leadWithActive && legs[goalIndex]?.mode !== activeMode ? { mode: activeMode } : legs[goalIndex];
      const targetId = goal?.bodyId ?? goal?.contactId ?? goal?.shipId ?? goal?.cargoId ?? null;
      const departure = loaded ? { status: path.extraction ? "boundary-crossing-in-forecast" : "not-reached-in-preview",
        boundaryCrossingAt: path.extraction?.time ?? null } : null;
      const reunion = goal?.mode === "rendezvous" && goal.shipId ?
        deps.Commands.rendezvousForecast(path, goal.shipId, view.rules) : null;
      const captureAt = path.captureApproach?.bodyId && goal?.bodyId && path.captureApproach.bodyId !== goal.bodyId ?
        null : path.captureApproach?.captureReady?.epoch ?? null;
      const reachedAt = reunion ? reunion.completedDwellAt : path.transitions?.find(t => t.index === goalIndex)?.time ??
        (legs.length === 1 ? path.goalReachedAt ?? path.formation?.actualArrivalAt : null) ?? null;
      let routeAt = goal?.mode === "capture" ? captureAt : reachedAt ??
        (legs.findIndex(l => l && l.mode === path.rendezvous?.goal) === goalIndex ? path.rendezvous?.safeRoute?.arrivalAt : null) ?? null;
      if (loaded && ["burn", "coast", "escape"].includes(activeMode)) routeAt = departure.boundaryCrossingAt;
      if (ctx.finite(path.failure?.time) && path.failure.time < routeAt && (path.failure.legIndex ?? 0) <= goalIndex) routeAt = null;
      const exposure = path.exposure?.coverage === "all sampled route legs within preview; not pre-arrival-only" ? path.exposure :
        routeExposure(view, path, 0, { requestedThrough: preview.end ?? view.time + (preview.horizon ?? 0) });
      const terminal = terminalRows ? path.terminalReadiness || (ship && terminalReadiness(safetyView, ship, command, path)) : undefined;
      const decision = terminal && terminalDecision(path, terminal, legs[terminal.legIndex ?? 0], view.time,
        view.rules.blastRadius ?? 12, physicalFuse);
      if (decision) terminalRows.set(id, decision);
      const physicalStrike = physicalFuse && !!decision;
      const failure = physicalStrike && strikeRunout(path.failure, decision.legIndex, view.time) ?
        path.collision || null : path.failure || path.collision;
      const historicalFailure = ctx.finite(failure?.time) && failure.time < view.time &&
        (ship?.flightProgress?.status === "failed" || ship?.flightProgress?.failure?.code === failure.code);
      const runout = decision?.issue?.scope === "held-evidence-guidance";
      const failed = failure || (physicalStrike && decision.issue && !runout);
      const entered = ctx.finite(decision?.arming.strikeStartedAt);
      const physicalFixed = !!decision?.fuse?.trigger;
      const trigger = physicalFixed ? "Armed physical trigger not evaluated." :
        decision?.nominalPass?.status === "conditional" ? "Held-estimate pass; detonation untested." : "Detonation untested.";
      const capResult = !runout ? null : decision.issue.fallback ?
        physicalFixed ? "If no detonation, forecast enters fallback at the guidance cap." : "Fallback at cap if no detonation." :
        physicalFixed ? "If no detonation, forecast guidance ends at the cap." : "Guidance ends at cap if no detonation.";
      const result = physicalStrike ?
        (failed ? `${historicalFailure ? "Standing route already failed." : "Forecast route failure."} Armed physical trigger not evaluated.` :
          trigger + " " + (!entered ? "No active strike leg sampled in this forecast." :
            capResult ?? "Forecast ends before guidance-cap runout.")) : null;
      const safety = routeSafety(safetyView, { ...path, exposure }, command, clock, terminal);
      if (physicalStrike) {
        safety.effectiveness = ctx.pick(safety.effectiveness, ["through", ...(entered ? ["deadlineAt"] : []), ...(failure ? ["failure"] : [])]);
        safety.arming.strikeStartedAt = decision.arming.strikeStartedAt;
        safety.arming.status = decision.arming.status;
        if (physicalFixed) {
          delete safety.arming.closestEstimate;
          delete safety.arming.rangeAssessedThrough;
        }
      }
      return { shipId: id, ...(result ? { result } : {}), goal: goal?.mode ?? path.rendezvous?.goal ?? null, targetId,
        ...ctx.pick(path, ["captureClockComparison"]),
        targetKind: goal?.contactId || goal?.cargoId ? "contact" : goal?.bodyId ? "public-body" : goal?.shipId ? "friendly-hull" : null,
        ...(leadWithActive ? { activeLeg: { legIndex, mode: activeMode, loaded }, ...(departure ? { departure } : {}),
          ...(completedCaptureLegs.length ? { completedCaptureLegs } : {}) } : {}),
        ...(physicalStrike && !failed ? {} : {
          status: historicalFailure ? "standing-program-already-failed" : failed ? "predicted-failure" :
            !goal ? "continuous" : ctx.finite(routeAt) ? "goal-reached-in-forecast" : "not-reached-in-preview" }),
        arrivalAt: ctx.finite(routeAt) ? routeAt : null, etaSeconds: ctx.finite(routeAt) ? Math.max(0, routeAt - view.time) : null,
        ...(reunion ? { rendezvous: reunion } : {}),
        assumptions: readinessAssumptions,
        threats: routeThreatSummary({ ...path, exposure }),
        arrivalBasis: loaded && ["burn", "coast", "escape"].includes(activeMode) ? "integrated loaded boundary crossing; conditional forecast" :
          goal?.mode === "capture" ? "integrated capture eligibility; continuous attendance not certified" :
            leadWithActive ? "integrated active leg" : "integrated final authored goal",
        ...(failure ? { failure: ctx.pick(failure, ["code", "time", "bodyId", "legIndex"]) } : {}),
        ...(historicalFailure ? { historicalFailure: true } : {}),
        exposure: exposure ? { start: exposure.start, through: exposure.through,
          nominalSeconds: exposure.rangedHypotheses ? exposure.anyContactExposedSeconds : null,
          possibleSeconds: exposure.anyContactPossibleExposedSeconds, firstInsideAt: exposure.firstInsideAt,
          firstRangeReliefAt: exposure.firstRangeReliefAt, outsideNominalSeconds: exposure.outsideNominalEnvelopeSeconds,
          unassessedSeconds: exposure.unassessedWithinSeconds + exposure.unassessedAfterSeconds,
          rangedHypotheses: exposure.rangedHypotheses } : null,
        blastClosePass: exposure?.blastClosePass ?? null,
        bodyScreening: "unassessed; range relief is not cover",
        capability: { alive: ship?.alive !== false,
          captureModules: ship?.inventory?.filter(m => m.type === "capture" && m.hp > 0).length ?? null,
          driveModules: ship?.inventory?.filter(m => m.type === "drive" && m.hp > 0).length ?? null,
          captureReadiness: !leadWithActive || goal?.mode === "capture" ? captureForecastReadiness(path) : null,
          captureSlots: slots ? ctx.cargoMargins(slots) : null,
          completionAt: path.milestones?.pickupAt ?? null,
          ...(path.milestones?.pickups?.[0]?.assumes ? { pickupAssumption: path.milestones.pickups[0].assumes } : {}),
          originalGoalCertified: ctx.finite(routeAt) && !(path.failure || path.fallbacks?.length) },
        clearance: publicSurfaceStatus(path),
        detection: path.payloadEmissions ? { conditionalFirstDetection: path.payloadEmissions.conditionalFirstDetection,
          poweredInsideAssumedEnvelope: path.payloadEmissions.rows.some(r => r.detection?.burnsInsideAssumedEnvelope),
          actualDetectionUnknown: true, inspectFacet: "emissions" } : null,
        ...(path.fallbacks?.length ? { fallbacks: path.fallbacks.map(f => ({ fromLeg: f.fromLeg, toLeg: f.toLeg, at: f.at, code: f.failure?.code })) } : {}),
        publicSurfaceRoute: publicSurfaceStatus(path).status,
        routeSafety: safety,
        ...(path.arrival ? { powerETA: { ratedAt: path.arrival.rated?.at ?? null,
          emergencyAt: path.arrival.emergency?.at ?? null, commanded: path.arrival.commandedPowerMode } } : {}),
        ...(path.payloadEmissions ? { payloadDrive: { coldSeconds: path.payloadEmissions.coldDriveSeconds,
          thrustSeconds: path.payloadEmissions.thrustOnSeconds, unreachedLegs: path.payloadEmissions.unreachedLegs.length,
          inspectFacet: "emissions" } } : {}),
        payload: !!ship?.inventory?.some(m => m.type === "warhead" && m.hp > 0) };
    });
    const picture = rows.some(r => r.targetKind === "contact") ? ctx.fleetPicture(view).rows : [];
    for (const row of rows.filter(r => r.targetKind === "contact")) {
      const local = ctx.canonicalContact(view, row.targetId, row.shipId);
      const group = local && picture.find(g => g.members.some(c => c.id === local.id &&
        (c.ownerId ?? c.receiverId) === row.shipId));
      if (group) row.fleetTargetId = group.id;
    }
    const address = row => row.fleetTargetId ?? row.targetId;
    const groups = [];
    for (const targetId of new Set(rows.map(address).filter(Boolean))) {
      const members = rows.filter(r => address(r) === targetId), times = members.map(r => r.arrivalAt);
      if (members.length < 2) continue;
      const complete = times.every(ctx.finite);
      const sameGoal = members.every(r => r.goal === members[0].goal);
      groups.push({ targetId, goal: sameGoal ? members[0].goal : "different-goals",
        assessed: times.filter(ctx.finite).length, total: members.length,
        arrivalSpreadSeconds: complete && sameGoal ? Math.max(...times) - Math.min(...times) : null });
    }
    const payloadGroups = [];
    for (const targetId of new Set(rows.filter(r => r.payload && r.goal === "strike").map(address).filter(Boolean))) {
      const ids = rows.filter(r => r.payload && r.goal === "strike" && address(r) === targetId).map(r => r.shipId);
      if (ids.length < 2) continue;
      const check = payloadApproach(view, preview, { shipIds: ids.slice(0, 8), contactId: targetId, rangeKm: 100 }, command);
      if (ids.length > 8) for (const field of ["integratedRoute", "coldCoastReference"]) {
        const group = check.arrivalTogether[field];
        group.selectedSubsetSpreadSeconds = group.spreadSeconds; group.total = ids.length;
        group.spreadSeconds = null; group.withinTolerance = null;
      }
      payloadGroups.push({ targetId, rangeKm: 100, selected: Math.min(8, ids.length), omittedShips: Math.max(0, ids.length - 8),
        ...check.arrivalTogether });
      for (const entry of check.rows) {
        const row = rows.find(r => r.shipId === entry.shipId);
        row.rangeEntryAt = entry.route?.entryAt ?? null;
        row.coldCoastReferenceAt = entry.coastReference?.entryAt ?? null;
      }
    }
    const preArmRisk = row => {
      const risk = row.routeSafety.exposure.beforeArming;
      return !!risk && (risk.firstExposureAt !== null || risk.possibleSeconds > 0);
    };
    const selected = new Set((command.groups || []).filter(g => g.flight).flatMap(g => g.shipIds));
    rows.sort((a, b) => (terminalRows ? Number(terminalRows.has(b.shipId)) - Number(terminalRows.has(a.shipId)) : 0) ||
      Number(selected.has(b.shipId)) - Number(selected.has(a.shipId)) ||
      Number(!!b.captureClockComparison) - Number(!!a.captureClockComparison) ||
      Number(!!a.historicalFailure) - Number(!!b.historicalFailure) ||
      Number(b.status === "predicted-failure") - Number(a.status === "predicted-failure") ||
      Number(preArmRisk(b)) - Number(preArmRisk(a)) ||
      Number(["conditional-nominal-close-pass", "conditional-uncertainty-close-pass"].includes(b.blastClosePass?.status)) -
        Number(["conditional-nominal-close-pass", "conditional-uncertainty-close-pass"].includes(a.blastClosePass?.status)) ||
      (a.exposure?.firstInsideAt ?? Infinity) - (b.exposure?.firstInsideAt ?? Infinity) || a.shipId.localeCompare(b.shipId));
    const closePasses = rows.filter(r => ["conditional-nominal-close-pass", "conditional-uncertainty-close-pass"].includes(r.blastClosePass?.status));
    const unarmed = rows.filter(preArmRisk);
    const summary = ctx.compactNumbers({ ...(clock ? { objective: ctx.pick(clock, ["role", "bodyId", "level", "timeLimit", "defenderLowerBound",
        "earliestIfResumedNow", "slackSeconds", "latestResumeAt", "basis"]) } : {}),
      rows: rows.slice(cursor, cursor + limit), total: rows.length,
      nextCursor: cursor + limit < rows.length ? cursor + limit : null,
      arrivalGroups: groups.slice(0, 4), omittedArrivalGroups: Math.max(0, groups.length - 4),
      payloadArrivalTogether: payloadGroups.slice(0, 4), omittedPayloadGroups: Math.max(0, payloadGroups.length - 4),
      blastRisk: { hulls: closePasses.length, rows: closePasses.slice(0, 3).map(r => ({ shipId: r.shipId,
        ...ctx.pick(r.blastClosePass, ["status", "closestApproachKm", "firstAt", "possibleFirstAt", "nominalSeconds", "possibleSeconds"]) })),
        omittedHulls: Math.max(0, closePasses.length - 3),
        unknownHulls: rows.filter(r => !r.blastClosePass || r.blastClosePass.status.startsWith("unknown")).length },
      ...(unarmed.length ? { preArmRisk: { hulls: unarmed.length,
        rows: unarmed.slice(0, 2).map(r => ({ shipId: r.shipId, armedAt: r.routeSafety.arming.forecastArmedAt,
          ...ctx.pick(r.routeSafety.exposure.beforeArming, ["firstExposureAt", "seconds", "possibleSeconds", "laserReferenceKm"]) })),
        omittedHulls: Math.max(0, unarmed.length - 2),
        recovery: "Compare faster terminal, arm:'immediate', escort/jammer screen or another axis; CV reference exposure, not survival." } } : {}),
      scope: "All sampled legs and post-arrival time. Integrated goal completion differs from 100km payload range entry and gravity-free cold CV reference. Delivered enemy CV/3σ laser and conditional12km blast envelopes only; unknown threats, fit/arming, manoeuvres, firing, public-body screening and survival unassessed. Public-surface clear is not blast-safe. First range relief can precede re-entry. Initial capture eligibility does not certify continuous attendance.",
      omittedFailures: rows.slice(0, cursor).concat(rows.slice(cursor + limit)).filter(r => r.status === "predicted-failure").length });
    if (terminalRows) for (const row of summary.rows) {
      const terminal = terminalRows.get(row.shipId);
      if (terminal) row.terminal = terminal;
    }
    return summary;
  }
function trimStrikePreview(result, budget) {
    const rows = result.decisionRoutes;
    if (!rows.some(row => row.terminal)) return;
    const cap = Math.min(budget, 4096) - 256;
    const details = name => ({ tool: "inspect_preview", arguments: { previewId: result.previewId,
      facet: "coordination", ...(name ? { name } : {}) } });
    for (const key of ["coordination", "routeSafety", "captureReadiness"]) {
      if (!result[key] || ctx.bytes(result) <= cap) continue;
      const names = [...new Set(rows.map(r => r.alternative).filter(Boolean))];
      if (key === "coordination") result[key] = names.length ? { alternatives: names.map(details) } : { details: details() };
      else delete result[key]; // The same coordination call opens these facets.
    }
    if (result.failures?.rows.length && ctx.bytes(result) > cap) {
      const failures = result.failures.rows.filter(failure => !rows.some(r =>
        r.shipId === failure.shipId && r.alternative === failure.name && r.terminal?.issue?.code === failure.code &&
        r.terminal.issue.legIndex === failure.legIndex));
      result.failures = { ...result.failures, rows: failures,
        omitted: result.failures.omitted + result.failures.rows.length - failures.length };
    }
    if (result.routeReview && ctx.bytes(result) > cap) {
      const blocker = result.routeReview.firstBlocker;
      const covered = blocker && rows.some(r => r.shipId === blocker.shipId &&
        r.terminal?.issue?.code === blocker.code && r.terminal.issue.legIndex === blocker.legIndex);
      if (covered || (!blocker && !result.routeReview.firstWarning)) delete result.routeReview;
      else if (rows.length > 1) {
        result.routeReview = {
          ...(result.routeReview.through !== undefined ? { through: result.routeReview.through } : {}),
          ...(blocker ? { firstBlocker: ctx.pick(blocker, ["code", "shipId", "legIndex", "path", "at"]) } : {}),
          ...(result.routeReview.firstWarning ? { firstWarning: ctx.pick(result.routeReview.firstWarning, ["code", "shipId", "legIndex"]) } : {}),
        };
        if (ctx.bytes(result) > cap) delete result.routeReview;
      }
    }
    if (ctx.bytes(result) <= cap) return;
    result.decisionRoutes = [...rows];
    while (result.decisionRoutes.length > 1 && ctx.bytes(result) > cap) {
      result.decisionRoutes.pop();
      result.omittedDecisionRoutes++;
    }
  }
function previewSummary(value, budget = 4096) {
    if (value.decisionRoutes && !value.forecast && !value.alternatives) {
      const result = { ...value, ...(value.commitment ? { commitment: ctx.compactCommitment(value.commitment) } : {}) };
      for (const key of ["approachPlot", "comparison"]) if (result[key] && ctx.bytes(result) > Math.min(budget, 4096) - 512)
        result[key] = { total: result[key].rows?.length ?? null,
          details: { tool: "read_context_result", path: [key] } };
      if (result.decisionRoutes.some(row => row.terminal)) trimStrikePreview(result, budget);
      else for (const key of ["coordination", "routeSafety", "captureReadiness"]) if (result[key] && ctx.bytes(result) > Math.min(budget, 4096) - 512)
        result[key] = { details: { tool: "inspect_preview", previewId: value.previewId, facet: "coordination" } };
      return result;
    }
    const result = { previewId: value.previewId, snapshotId: value.snapshotId, pathAccess: value.pathAccess,
      ...(value.routeReview ? { routeReview: value.routeReview } : {}),
      assumes: value.forecast?.assumes ?? value.alternatives?.find(row => row.forecast)?.forecast.assumes,
      ...(value.commitment ? { commitment: ctx.compactCommitment(value.commitment) } : {}) };
    const compact = c => c ? { ...c, rows: [...c.rows], arrivalGroups: [...c.arrivalGroups],
      payloadArrivalTogether: [...c.payloadArrivalTogether],
      ...(c.blastRisk ? { blastRisk: { ...c.blastRisk, rows: [...c.blastRisk.rows] } } : {}),
      ...(c.preArmRisk ? { preArmRisk: { ...c.preArmRisk, rows: [...c.preArmRisk.rows] } } : {}) } : null;
    const summaries = value.alternatives ? value.alternatives.map(a => ({ name: a.name,
      ...(a.error ? { error: { code: a.error.code, issueCount: a.error.issues?.length ?? 0 } } :
        { coordination: compact(a.forecast?.coordinationSummary) }) })) :
      [{ coordination: compact(value.forecast?.coordinationSummary) }];
    const objective = summaries.find(s => s.coordination?.objective)?.coordination.objective;
    if (objective) result.objective = objective;
    result.decisionRoutes = summaries.flatMap(s => (s.coordination?.rows || []).slice(0, 8).map(row => ({
      ...(s.name ? { alternative: s.name } : {}),
      ...ctx.pick(row, ["shipId", "result", "goal", "status", "activeLeg", "departure", "completedCaptureLegs", "captureClockComparison",
        ...(!row.terminal || row.arrivalAt != null ? ["arrivalAt", "etaSeconds"] : [])]),
      ...(row.result && row.failure ? { failure: row.failure } : {}),
      ...(!row.terminal ? { timing: ctx.pick(row.routeSafety?.timing, ["role", "contestEta", "earliestDefenderSecure", "captureDenial",
        "captureReadyAt", "secureAt", "timeLimit", "slackSeconds"]) } : {}),
      completion: row.terminal ? ctx.pick(row.routeSafety?.effectiveness, row.terminal.guidanceLimit ? ["through"] : ["through", "deadlineAt"]) :
        ctx.pick(row.routeSafety?.effectiveness, ["status", "through", "deadlineAt"]),
      clearance: row.routeSafety?.clearance?.status ?? row.clearance?.status ?? "unassessed",
      ...(row.routeSafety?.clearance?.hazard ? { clearanceHazard: row.routeSafety.clearance.hazard } : {}),
      ...(!row.terminal ? {
        eligibility: ctx.pick(row.capability?.captureReadiness, ["eligibleAt", "altitudeKm", "altitudeLimitKm", "speedResidualKmS", "speedLimitKmS"]),
        exposure: row.routeSafety?.exposure?.status ?? "unassessed",
        firstExposureAt: row.exposure?.firstInsideAt ?? null } : {}),
      ...(!row.terminal || row.historicalFailure ? { historicalFailure: !!row.historicalFailure } : {}),
      ...(row.terminal ? { terminal: { ...row.terminal, inspect: { tool: "inspect_preview",
        arguments: { previewId: value.previewId, shipId: row.shipId, ...(s.name || value.name ? { name: s.name ?? value.name } : {}),
          facet: "history" } } } } : {}) })));
    if (result.decisionRoutes.some(row => row.terminal))
      result.decisionRoutes.sort((a, b) => Number(!!b.terminal) - Number(!!a.terminal));
    result.decisionRoutes = result.decisionRoutes.slice(0, 8);
    result.omittedDecisionRoutes = Math.max(0, summaries.reduce((sum, s) =>
      sum + (s.coordination?.total ?? s.coordination?.rows.length ?? 0), 0) - result.decisionRoutes.length);
    result.scope = result.decisionRoutes.length && result.decisionRoutes.every(row => row.terminal) ?
      "Own route and receiver-delivered CV/3σ evidence only. Clearance and arming do not predict survival or future detections." :
      summaries.find(s => s.coordination)?.coordination.scope;
    for (const s of summaries) if (s.coordination) delete s.coordination.scope;
    const rescueRows = [...(value.forecast?.rescueReadiness?.rows || []),
      ...(value.alternatives || []).flatMap(a => (a.forecast?.rescueReadiness?.rows || []).map(r => ({ ...r, alternative: a.name })))];
    const rescueRisks = rescueRows.filter(row => row.chain?.risk.length);
    if (rescueRisks.length) result.mustSee = { code: "RESCUE_CHAIN_RISK", count: rescueRisks.length,
      rows: rescueRisks.slice(0, 2).map(row => ({ shipId: row.shipId, targetId: row.targetId,
        ...(row.alternative ? { alternative: row.alternative } : {}),
        risk: row.chain.risk, operationalAt: row.chain.gates.operationalAt,
        optimisticOperationalAt: row.chain.gates.optimisticOperationalAt,
        objectiveSlackSeconds: row.chain.objective?.slackSeconds ?? null,
        inspect: row.chain.inspect })),
      omitted: Math.max(0, rescueRisks.length - 2), meaning: "Rescue readiness is not safe departure or survival." };
    const warnings = [...(value.forecast?.warnings || []).filter(w => w.dropsCaptureEligibility),
      ...(value.alternatives || []).flatMap(a => (a.forecast?.warnings || []).filter(w => w.dropsCaptureEligibility)
        .map(w => ({ ...w, alternative: a.name }))),
      ...(value.defence?.warnings || []), ...(value.forecast?.jammingWarnings || []),
      ...(value.forecast?.warnings || []).filter(w => w.code === "POWERED_PAYLOAD_APPROACH")];
    if (warnings.length) result.warnings = { count: warnings.length, omitted: Math.max(0, warnings.length - 4),
      rows: warnings.slice(0, 4).map(w => ctx.pick(w, ["code", "shipId", "legIndex", "thrustOnSeconds", "message",
        "alternative", "dropsCaptureEligibility"])) };
    result.coordination = summaries;
    const readiness = summaries.flatMap(s => (s.coordination?.rows || []).filter(r => r.capability?.captureReadiness)
      .map(r => ({ ...(s.name ? { name: s.name } : {}), shipId: r.shipId,
        ...ctx.pick(r.capability.captureReadiness, ["bodyId", "eligibleAt", "altitudeKm", "altitudeLimitKm",
          "speedResidualKmS", "speedLimitKmS", "velocityFrame", "continuity"]) })));
    if (readiness.length) result.captureReadiness = { rows: readiness.slice(0, 4), total: readiness.length,
      omitted: Math.max(0, readiness.length - 4),
      coverage: "Initial coordination page; inspect_preview coordination for subsequent hulls.",
      meaning: "First geometry, not continuous attendance, qualified pickup or survival. Uncontested; no enemy fire." };
    const safety = summaries.flatMap(s => (s.coordination?.rows || []).filter(r => r.routeSafety)
      .map(r => ({ ...(s.name ? { name: s.name } : {}), ...r.routeSafety, arming: { ...r.routeSafety.arming } })));
    const safetyTotal = summaries.reduce((sum, s) => sum + (s.coordination?.total ?? s.coordination?.rows.length ?? 0), 0);
    if (safety.length) result.routeSafety = { rows: safety.slice(0, 2), total: safetyTotal,
      omitted: Math.max(0, safetyTotal - 2), detail: "inspect_preview coordination or a shipId for the same routeSafety and exact samples" };
    const failures = summaries.flatMap(s => (s.coordination?.rows || []).filter(r => r.failure && !r.historicalFailure)
      .map(r => ({ ...(s.name ? { name: s.name } : {}), shipId: r.shipId, ...r.failure })));
    const failureTotal = failures.length + summaries.reduce((sum, s) => sum + (s.coordination?.omittedFailures || 0), 0);
    if (failureTotal) result.failures = { rows: failures.slice(0, 2), total: failureTotal,
      omitted: Math.max(0, failureTotal - 2), detail: "inspect_preview coordination; failures precede other routes" };
    for (const summary of summaries) if (summary.coordination) summary.coordination.rows =
      summary.coordination.rows.map(row => ({ ...ctx.pick(row, ["shipId", "goal", "targetId", "status", "arrivalAt", "etaSeconds", "historicalFailure"]),
        ...(row.failure && !row.historicalFailure ? { failure: row.failure } : {}),
        firstExposureAt: row.exposure?.firstInsideAt ?? null,
        detail: { tool: "inspect_preview", previewId: value.previewId, shipId: row.shipId,
          ...(summary.name ? { name: summary.name } : {}), facet: "route" } }));
    trimStrikePreview(result, budget);
    while (ctx.bytes(result) > Math.min(budget, 12288) - 512) {
      const largest = summaries.map(s => s.coordination).filter(Boolean).sort((a, b) => b.rows.length - a.rows.length)[0];
      if (largest?.rows.length) {
        const removed = largest.rows.pop();
        if (removed.status === "predicted-failure") largest.omittedFailures++;
        largest.nextCursor = largest.rows.length;
      } else {
        const groups = summaries.map(s => s.coordination).filter(c => c?.payloadArrivalTogether.length || c?.arrivalGroups.length)[0];
        if (!groups) {
          if (result.decisionRoutes.length > 1) { result.decisionRoutes.pop(); result.omittedDecisionRoutes++; continue; }
          if (result.routeSafety?.rows.length > 1) { result.routeSafety.rows.pop(); result.routeSafety.omitted++; continue; }
          if (result.captureReadiness?.rows.length > 1) { result.captureReadiness.rows.pop(); result.captureReadiness.omitted++; continue; }
          const risk = summaries.flatMap(s => [s.coordination?.blastRisk, s.coordination?.preArmRisk])
            .filter(r => r?.rows.length).sort((a, b) => b.rows.length - a.rows.length)[0];
          if (risk) { risk.rows.pop(); risk.omittedHulls++; continue; }
          if (result.warnings?.rows.length > 1) { result.warnings.rows.pop(); result.warnings.omitted++; continue; }
          if (result.mustSee?.rows.length > 1) { result.mustSee.rows.pop(); result.mustSee.omitted++; continue; }
          if (result.failures?.rows.length > 1) { result.failures.rows.pop(); result.failures.omitted++; continue; }
          const safetyRow = result.routeSafety?.rows.find(r => r.arming.condition || r.assumptions);
          if (safetyRow) { delete safetyRow.arming.condition; delete safetyRow.assumptions; continue; }
          const repeatedRecovery = summaries.filter(s => s.coordination?.preArmRisk?.recovery);
          if (repeatedRecovery.length) {
            result.preArmRecovery = repeatedRecovery[0].coordination.preArmRisk.recovery;
            for (const s of repeatedRecovery) delete s.coordination.preArmRisk.recovery;
            continue;
          }
          break;
        }
        if (groups.payloadArrivalTogether.length) { groups.payloadArrivalTogether.pop(); groups.omittedPayloadGroups++; }
        else { groups.arrivalGroups.pop(); groups.omittedArrivalGroups++; }
      }
    }
    return result;
  }
function receiverPreview(preview, rawAccess) {
    function rewrite(value) {
      if (typeof value === "string") return value.replaceAll("inspect_preview", "read_context_result via rawAccess");
      if (Array.isArray(value)) return value.map(rewrite);
      if (!value || typeof value !== "object") return value;
      if (value.tool === "inspect_preview") return rawAccess || { unavailable: "Full forecast not retained by this transport." };
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, rewrite(child)]));
    }
    const projected = rewrite(compactAgentPreview(preview));
    const scope = (forecast, prefix = []) => {
      if (!forecast || typeof forecast !== "object") return;
      const access = (path, limit) => rawAccess ? { ...rawAccess, path: [...(rawAccess.path || []), ...prefix, ...path],
        ...(limit ? { offset: 0, limit } : {}) } : { unavailable: "Full forecast not retained." };
      if (forecast.validation) forecast.validation = { scope: forecast.validation.scope,
        submitted: false, message: "Preview only. stage_actions then submit_decision validates; later failures can lie beyond this horizon." };
      if (forecast.assumptions) forecast.assumptions = "Own/public physics; delivered contacts coast. Capture assumes the target is present and no new contest. Formation uses delivered lead reports. Geometry is not weapon readiness or survival; enemy manoeuvres/damage remain unknown.";
      if (forecast.sampling) forecast.sampling = "Stored endpoints, boundaries and extrema only. sampleAccess reads exact retained samples.";
      for (const key of ["coordination", "localFleets", "formations"]) if (forecast[key]?.length === 0) delete forecast[key];
      for (const [i, path] of (forecast.paths || []).entries()) {
        const base = ["paths", String(i)];
        path.sampleAccess = access([...base, "points"], 12);
        if (path.payloadEmissions) path.payloadEmissions.sampleAccess = access([...base, "payloadEmissions", "rows"], 12);
        if (path.propulsionLoss) path.propulsionLoss.sampleAccess = access([...base, "propulsionLoss", "points"], 12);
        const exposure = path.exposure;
        if (exposure && exposure.rangedHypotheses === 0 && !exposure.contacts?.length && !exposure.omittedContacts &&
            ["laser", "payload"].every(k => !exposure.deliveredThreats?.[k]?.bearingOnlyHypotheses))
          path.exposure = { rangedHypotheses: 0, status: exposure.status, details: access([...base, "exposure"]) };
        else if (exposure?.basis) exposure.basis = exposure.basis.replaceAll("Commander-delivered", "Receiver-delivered");
        for (const point of [path.startpoint, path.endpoint]) if (point) for (const key of ["x", "y", "vx", "vy"])
          if (ctx.finite(point[key])) point[key] = Number(point[key].toFixed(key.startsWith("v") ? 6 : 3));
      }
      for (const [i, alternate] of (forecast.alternatives || []).entries())
        scope(alternate.forecast, [...prefix, "alternatives", String(i), "forecast"]);
    };
    scope(projected);
    return projected;
  }
function compactAgentPreview(preview, { command, view, approach, shipId, terminalDecisions } = {}) {
    if (deps.Commands) preview = deps.Commands.forecastResult(preview, preview.start);
    if (preview.alternatives) return {
      ...ctx.pick(preview, ["turn", "start", "end", "horizon", "basis", "assumptions", "warnings", "notices", "validation"]),
      alternatives: preview.alternatives.map(a => ({ name: a.name, ...(a.error ? { error: a.error } :
        { forecast: compactAgentPreview(a.forecast, { command: a.command, view, approach, shipId, terminalDecisions }) }) })),
    };
    return { ...ctx.pick(preview, ["turn", "start", "end", "horizon", "basis", "assumes", "assumptions", "warnings", "notices", "validation",
      "coordination", "localFleets", "formations", "laneClearance"]),
      ...(preview.rescueReadiness ? { rescueReadiness: { rows: preview.rescueReadiness.slice(0, 4).map(compactReadiness),
        total: preview.rescueReadiness.length, omitted: Math.max(0, preview.rescueReadiness.length - 4) } } : {}),
      representation: "numerical-forecast-summary",
      ...(approach && view ? { approachPlot: payloadApproach(view, preview, approach, command) } : {}),
      ...(view ? { coordinationSummary: coordinationSummary(view, preview, command, { shipId, terminalDecisions }) } : {}),
      ...(view ? { jammingWarnings: ctx.jammingWarnings({ ...view,
        own: command?.reconfigure?.length ? deps.Commands.projectTopology(view.own, command) : view.own }, command) } : {}),
      sampling: "Endpoints, boundary pairs and extrema of stored samples only; no fitted curve, interpolation or exact continuous extrema. Read exact sample pages for geometry.",
      paths: (preview.paths || []).map(path => {
        const points = path.points || [];
        const breakpoints = [], frames = new Map();
        for (let i = 0; i < points.length; i++) {
          const p = points[i], prior = points[i - 1];
          const changed = prior && ["layer", "segment", "legIndex", "mode"].filter(k => p[k] !== prior[k]);
          const jump = prior && p.time === prior.time && (p.x !== prior.x || p.y !== prior.y);
          const impulse = prior && p.time === prior.time && (p.vx !== prior.vx || p.vy !== prior.vy);
          if (changed?.length || jump || impulse) breakpoints.push({ beforeIndex: i - 1, afterIndex: i,
            reasons: [...changed, ...(jump ? ["same-epoch-position-discontinuity"] : []),
              ...(impulse ? ["same-epoch-velocity-discontinuity"] : [])], before: prior, after: p });
          const key = JSON.stringify([p.layer ?? null, p.segment ?? null]);
          if (!frames.has(key)) frames.set(key, { layer: p.layer ?? null, segment: p.segment ?? null,
            firstSampleIndex: i, lastSampleIndex: i, speed: null, radius: null });
          const frame = frames.get(key); frame.lastSampleIndex = i;
          for (const [field, value] of [["speed", [p.vx, p.vy].every(ctx.finite) ? Math.hypot(p.vx, p.vy) : null],
            ["radius", [p.x, p.y].every(ctx.finite) ? Math.hypot(p.x, p.y) : null]]) if (ctx.finite(value)) {
            frame[field] = frame[field] ? [Math.min(frame[field][0], value), Math.max(frame[field][1], value)] : [value, value];
          }
        }
        const included = new Set(points.length ? [0, points.length - 1] : []);
        for (const b of breakpoints) { included.add(b.beforeIndex); included.add(b.afterIndex); }
        const control = command?.groups?.find(g => g.shipIds?.includes(path.id || path.shipId))?.flight;
        return { ...ctx.pick(path, ["id", "shipId", "status", "failure", "collision", "milestones", "captureBlocked", "propulsion", "transitions",
          "operationReadiness", "captureApproach", "extraction", "horizonLimited", "previewCoverage", "docking", "conditional", "localFleetId", "formation", "encounters", "fuel", "heat",
          "phases", "approach", "arrival", "stations", "exposure", "rendezvous", "captureClockComparison"]),
          collision: publicSurfaceStatus(path).status === "impact" ? true :
            publicSurfaceStatus(path).status === "unassessed" ? null : false,
          surfaceAssessment: publicSurfaceStatus(path),
          ...(path.propulsionLoss ? { propulsionLoss: {
            ...Object.fromEntries(Object.entries(path.propulsionLoss).filter(([key]) => key !== "points")),
            sampleAccess: { shipId: path.id || path.shipId, facet: "propulsion-loss", cursor: 0, pageSize: 24 },
          } } : {}),
          ...(path.payloadEmissions ? { payloadEmissions: {
            legs: path.payloadEmissions.total, thrustOnSeconds: path.payloadEmissions.thrustOnSeconds,
            coldDriveSeconds: path.payloadEmissions.coldDriveSeconds,
            unreachedLegs: path.payloadEmissions.unreachedLegs.slice(0, 3),
            omittedUnreachedLegs: Math.max(0, path.payloadEmissions.unreachedLegs.length - 3),
            rows: path.payloadEmissions.rows.slice(0, 3).map(row => ({
              legIndex: row.legIndex, mode: row.mode, from: row.from.time, through: row.through.time,
              drive: row.drive, thrustOnSeconds: row.thrustOnSeconds, thrustOffSeconds: row.thrustOffSeconds,
              ...(row.exposureWarning ? { exposureWarning: row.exposureWarning } : {}),
              concealment: row.concealment.map(c => ({ moduleId: c.moduleId, bands: c.bands, widthRad: c.widthRad,
                coverageAtEnd: c.through.rows.map(t => ({ contactId: t.contactId, coverage: t.coverage })) })),
            })),
            omittedLegs: Math.max(0, path.payloadEmissions.total - 3),
            sampleAccess: { shipId: path.id || path.shipId, facet: "emissions", cursor: 0 },
          } } : {}),
          ...(path.terminalReadiness ? { terminalReadiness: compactReadiness(path.terminalReadiness) } : {}),
          model: "numerically-integrated-own-forecast", velocityFrame: "barycentric-local",
          ...(path.captureApproach ? { arrivalForecast: {
            status: path.captureApproach.captureReady ? "predicted-capture-eligibility" : "unavailable",
            assumptions: readinessAssumptions,
            threats: routeThreatSummary(path),
            orbitArrivalAt: path.captureApproach.orbitArrival?.epoch ?? null,
            captureEligibleAt: path.captureApproach.captureReady?.epoch ?? null,
            geometry: captureForecastReadiness(path),
            assessedThrough: path.captureApproach.assessedThrough,
            ...(!path.captureApproach.captureReady ? { recovery: path.failure ?
              "Inspect the path failure; change flight/approach before previewing again. This forecast does not prove all approaches impossible." :
              "Capture geometry was not reached in this preview; extend the horizon or change the approach and preview again." } : {}),
          } } : {}),
          ...(path.formation ? { formation: ctx.pick(path.formation, ["formationId", "shipId", "leadId", "offset", "arrivalAt",
            "earliestAfter", "acceleration", "constraint", "peakAcceleration", "speedBound", "feasible", "actualArrivalAt",
            "arrivalResidual", "finalResidual", "poseAtLastScheduledArrival", "slotAtArrival"]) } : {}),
          ...(control ? { controlProgram: control } : {}),
          startpoint: points[0] ?? null, endpoint: points.at(-1) ?? null, pointCount: points.length,
          breakpoints, sampledExtrema: [...frames.values()],
          omitted: { points: points.length - included.size, dockingHistory: path.dockingHistory?.length || 0 },
          ...(path.intercept || path.interceptPlan ? { intercept: ctx.pick(path.intercept || path.interceptPlan,
            ["status", "mode", "profile", "reason", "arrivalAt", "range", "relativeSpeed", "horizon", "assumptions",
              "completionKind", "completionRange", "terminalGuidance", "execution"]) } : {}),
          sampleAccess: { shipId: path.id || path.shipId, cursor: 0, pageSize: 24 },
        };
      }) };
  }
function objectiveTiming(clock, view, path) {
    if (!ctx.secureSkirmish(clock?.scenario)) return null;
    const op = path.phases?.operation, r1 = n => ctx.finite(n) ? Number(n.toFixed(1)) : null;
    if ((op?.bodyId ?? path.captureApproach?.bodyId) !== clock.bodyId) return null;
    const ready = r1(path.captureApproach?.captureReady?.epoch ?? (path.phases?.arrival?.goal === "capture-ready" ? path.phases.arrival.at : null));
    if (clock.role === "attacker") {
      const deadline = clock.defenderLowerBound;
      const ship = view.own.find(s => s.id === (path.id ?? path.shipId));
      const slots = ship && ctx.captureSlots(view, ship);
      const capable = ship?.alive !== false && slots?.capacity > 0 && slots.free !== 0;
      return { role: "attacker", contestEta: capable ? ready : null, earliestDefenderSecure: deadline,
        captureAvailability: slots?.status ?? "unknown",
        captureDenial: !capable ? "no-operational-empty-capture-hardware" : ready === null ? "not-reached-in-preview" :
          !ctx.finite(deadline) ? "coupling-private" : ready >= deadline ? "route-misses-unpaused-lower-bound" : "conditional-before-lower-bound",
        slackSeconds: capable && ctx.finite(ready) && ctx.finite(deadline) ? r1(deadline - ready) : null,
        ...(ready === null ? { note: "capture-ready not reached in horizon" } : deadline === null ? { note: "defender coupling private; could secure any time" } : {}) };
    }
    const secureAt = r1(op?.earliestCompletionAt ?? (ctx.finite(ready) ? ready + clock.excavationRemaining + (view.rules.captureDwell ?? 300) : null));
    return { role: "defender", captureReadyAt: ready, secureAt, timeLimit: clock.timeLimit,
      slackSeconds: ctx.finite(secureAt) ? r1(clock.timeLimit - secureAt) : null, ...(secureAt === null ? { note: "capture-ready not reached in horizon" } : {}) };
  }
const objectiveBasis = "objective: slackSeconds<0 = too late. Attacker contestEta (forecast capture-ready) vs earliest defender securing " +
    "(public rules + own readings, assumes unpaused defender work); defender secureAt (uncontested) vs time limit.";
function previewObjective(forecast, view, command = {}) {
    command ??= {};
    const clock = view && ctx.objectiveClock(view);
    const own = command.reconfigure?.length ? deps.Commands.projectTopology(view.own, command) : view?.own || [];
    const rows = (forecast?.paths || []).map(path => {
      const shipId = path.id ?? path.shipId, timing = objectiveTiming(clock, { ...view, own }, path);
      if (!timing) return null;
      const ship = own.find(s => s.id === shipId), patch = command.groups?.findLast(g => g.shipIds?.includes(shipId));
      const capture = ship?.inventory?.filter(m => m.type === "capture" && m.hp > 0 && !m.payloadId) ?? [];
      const shields = ship?.inventory?.filter(m => m.type === "shield" && m.hp > 0 &&
        deps.Commands.moduleSettings(ship, m, patch).enabled !== false) ?? [];
      const exposure = path.exposure ?? (view && path.points?.length ?
        routeExposure(view, path, 8, { requestedThrough: forecast.end }) : null);
      return { shipId, ...timing, ...(timing.role === "attacker" ? { protectedContest: {
        captureModules: capture.length, eligibleGeometryAt: capture.length ? timing.contestEta : null,
        status: !capture.length ? "no-live-capture-hardware" : timing.contestEta === null ? "not-reached-in-horizon" :
          timing.earliestDefenderSecure === null ? "defender-coupling-private" : timing.slackSeconds < 0 ?
            "after-securing-lower-bound" : "before-securing-lower-bound-if-work-unpaused",
        configuredShields: shields.length, shieldOwners: shields.slice(0, 2).map(m => deps.Commands.moduleOwner(ship, m, "enabled", patch)),
        fullRouteExposure: exposure ? ctx.pick(exposure, ["start", "through", "coverage", "status", "rangedHypotheses", "requestedThrough",
          "anyContactExposedSeconds", "anyContactPossibleExposedSeconds", "unassessedAfterSeconds",
          "unassessedWithinSeconds", "omittedContacts", "basis"]) : { status: "unavailable" },
        survival: "unknown; shields are configuration, not a future charge/arc survival guarantee; future hits and enemy responses unpredicted",
      } } : {}) };
    }).filter(Boolean).sort((a, b) => (b.protectedContest?.captureModules ?? 0) - (a.protectedContest?.captureModules ?? 0));
    return rows.length ? { rows: rows.slice(0, 4), ...(rows.length > 4 ? { omittedRows: rows.length - 4 } : {}), basis: objectiveBasis } : null;
  }
function previewComparison(result, alternatives = [], view = null, limit = 16) {
    if (!result?.alternatives?.length) return null;
    const r1 = n => ctx.finite(n) ? Number(n.toFixed(1)) : null, r4 = n => ctx.finite(n) ? Number(n.toFixed(4)) : null;
    const own = new Map((view?.own || []).map(s => [s.id, s])), clock = view && ctx.objectiveClock(view);
    const original = ship => {
      const x = ship?.extraction;
      if (!x || !ctx.finite(x.requiredExcavation)) return null;
      return { bodyId: x.bodyId ?? null, remainingWorkSeconds: r1(Math.max(0, x.requiredExcavation - (x.excavation ?? 0)) +
        Math.max(0, (x.requiredCoupling ?? 0) - (x.coupling ?? 0))) };
    };
    const rows = [];
    for (const alt of result.alternatives) {
      const command = alternatives.find(a => a.name === alt.name)?.command;
      if (alt.error) { rows.push({ alternative: alt.name, error: alt.error.code ?? "PREVIEW_FAILED" }); continue; }
      const addressed = new Set((command?.groups || []).flatMap(g => g.shipIds || []));
      const paths = (alt.forecast?.paths || []).filter(p => !addressed.size || addressed.has(p.id ?? p.shipId));
      for (const path of paths) {
        const id = path.id ?? path.shipId, group = command?.groups?.find(g => g.shipIds?.includes(id));
        const op = path.phases?.operation, orig = original(own.get(id));
        const clearance = publicSurfaceStatus(path);
        const surface = clearance.hazard ?? (path.failure?.code === "PREDICTED_SURFACE_IMPACT" ? path.failure : null);
        rows.push({ alternative: alt.name, shipId: id, flight: group?.flight ? "replaced" : "standing",
          ...ctx.pick(path, ["captureClockComparison"]),
          ratedAcceleration: r4(path.propulsion?.ratedAcceleration), peakAcceleration: r4(path.propulsion?.peakAcceleration),
          deltaV: r1(path.propulsion?.deltaV), lastBurnEnd: r1(path.propulsion?.lastBurnEnd),
          collisionAt: surface ? r1(surface.time ?? surface.at) : path.collision ? "collision" : null,
          clearance: clearance.status, ...(clearance.hazard ? { hazard: clearance.hazard } : {}),
          captureReadyAt: r1(path.captureApproach?.captureReady?.epoch ?? (path.phases?.arrival?.goal === "capture-ready" ? path.phases.arrival.at : null)),
          ...(timing => timing ? { objective: timing } : {})(objectiveTiming(clock, view, path)),
          ...(path.exposure ? { exposure: { firstInsideAt: path.exposure.firstInsideAt,
            maxContactExposedSeconds: path.exposure.maxContactExposedSeconds,
            anyContactExposedSeconds: path.exposure.anyContactExposedSeconds,
            anyContactPossibleExposedSeconds: path.exposure.anyContactPossibleExposedSeconds,
            start: path.exposure.start, through: path.exposure.through,
            unassessedAfterSeconds: path.exposure.unassessedAfterSeconds,
            unassessedWithinSeconds: path.exposure.unassessedWithinSeconds,
            status: path.exposure.status, legs: path.exposure.legs,
            unreachedLegIndices: path.exposure.unreachedLegIndices,
            closestApproachKm: path.exposure.closestApproachKm,
            conditional: true, coverage: path.exposure.coverage, omittedContacts: path.exposure.omittedContacts } } : {}),
          ratedArrivalAt: r1(path.arrival?.rated?.at), emergencyArrivalAt: r1(path.arrival?.emergency?.at),
          ...(path.arrival ? { commandedPowerMode: path.arrival.commandedPowerMode,
            powerLabelScope: path.arrival.powerLabelScope } : {}),
          ...(path.stations?.length ? { stationETAs: path.stations.map(s => ({
            legIndex: s.legIndex, commandedPowerMode: s.powerMode, commandedAt: r1(s.predictedAt),
            ratedAt: r1(s.eta?.rated?.at), emergencyAt: r1(s.eta?.emergency?.at),
            comparisonScope: s.eta?.scope,
          })) } : {}),
          ...(path.propulsionLoss ? { propulsionLoss: {
            status: path.propulsionLoss.status, lossAt: path.propulsionLoss.lossAt,
            through: path.propulsionLoss.through, impact: path.propulsionLoss.impact,
            escape: path.propulsionLoss.escape,
            exposedSeconds: path.propulsionLoss.exposure?.anyContactExposedSeconds,
          } } : {}),
          ...(path.rendezvous ? { rendezvous: { safeRoute: path.rendezvous.safeRoute,
            velocityMatching: path.rendezvous.velocityMatching, captureReadiness: path.rendezvous.captureReadiness,
            ...(path.rendezvous.activation ? { activation: path.rendezvous.activation } : {}),
            assumptions: path.rendezvous.assumptions } } : {}),
          ...(op || orig ? { work: { bodyId: op?.bodyId ?? orig?.bodyId ?? null, originalRemaining: orig?.remainingWorkSeconds ?? null,
            revisedRemaining: r1(op?.remainingWorkSeconds), ...(op?.couplingRestart ? { couplingLostSeconds: r1(op.couplingRestart.lostSeconds) } : {}),
            completionAt: r1(op?.earliestCompletionAt), legTimeoutAt: r1(op?.legTimeoutAt), status: op?.status ?? null } } : {}),
          ...(lanes => lanes.length ? { friendlyLane: lanes.some(l => l.clearAt === null) ? "obstructed-through-forecast" :
            { clearAt: r1(Math.max(...lanes.map(l => l.clearAt))), pairs: lanes.length } } : {})(
            (alt.forecast?.laneClearance?.pairs || []).filter(l => l.shooterId === id || l.blockerId === id)),
          status: path.failure?.code ?? path.status ?? null });
      }
    }
    return { basis: "Independent read-only forecasts from one own-information snapshot; no draft or order changed. Rows list hulls each alternative addresses." +
      (rows.some(r => r.objective) ? " " + objectiveBasis : "") +
      (rows.some(r => r.friendlyLane) ? " friendlyLane: when this hull's last own-hull laser-line obstruction clears (laneClearance assumptions; fire geometry only, not survival)." : ""),
      rows: rows.slice(0, limit), ...(rows.length > limit ? { omittedRows: rows.length - limit } : {}) };
  }
function protectiveOptions(view) {
    const ship = view.own[0], s = view.source;
    if (!ship || ship.alive === false) return null;
    const live = type => (ship.inventory || []).some(m => m.type === type && m.hp > 0);
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), round = (n, d = 4) => Number(n.toFixed(d));
    const beam = (s.own?.incomingBeams?.groups || ship.incomingBeams?.groups || [])
      .filter(g => ctx.finite(g.bearing) && ctx.finite(g.lastAt) && view.time - g.lastAt <= 60).sort((a, b) => b.lastAt - a.lastAt)[0];
    const fire = beam && { bearing: round(beam.bearing), bearingSigma: beam.bearingSigma ?? null, receipts: beam.receipts,
      ageSeconds: round(view.time - beam.lastAt, 2) };
    const options = [], authority = s.standingOrders?.authority;
    if (fire && live("shield") && authority?.systems?.includes("shield")) options.push({ id: "face-shields-incoming", evidence: fire,
      stage: { changes: [{ action: "shield", settings: { enabled: true, mode: "fixed", heading: fire.bearing,
        ...(live("laser") ? { strategy: "sync-open", syncSystem: "laser" } : { strategy: "steady" }) } }] },
      tradeoff: live("laser") ? "Raised toward received fire except during own laser pulses; other arcs are uncovered." :
        "Steady toward received fire; other arcs are uncovered." });
    if (fire && live("drive") && !authority?.evasion && authority?.flightModes?.includes("burn")) options.push({ id: "evade-incoming", evidence: fire,
      stage: { changes: [{ action: "burn", heading: round(wrap(beam.bearing + Math.PI)), power: 1, duration: 60 }] },
      tradeoff: "Leaves the assigned flight/task; the staged forecast shows body clearance. Restage the assigned goal when clear." });
    if (live("laser") && authority?.systems?.includes("laser")) {
      const tracks = view.contacts.filter(c => (c.ownerId ?? c.receiverId ?? ship.id) === ship.id && !c.mergedInto && !c.supersededBy &&
        c.kind === "track" && (c.layer ?? 0) === (ship.layer ?? 0) && ctx.finite(c.x) && ctx.finite(c.y) &&
        ctx.contactAge(view, c) !== null && ctx.contactAge(view, c) <= 30)
        .map(c => ({ c, rangeKm: Math.hypot(c.x - ship.x, c.y - ship.y) })).sort((a, b) => a.rangeKm - b.rangeKm).slice(0, 2);
      for (const { c, rangeKm } of tracks) options.push({ id: `laser-track-${c.id}`,
        evidence: { contactId: c.id, rangeKm: round(rangeKm, 0),
          ageSeconds: round(ctx.contactAge(view, c), 2) },
        stage: { changes: [{ action: "fire", settings: { enabled: true, mode: "track", targetId: c.id, targetIds: null, firePolicy: "standard" } }] },
        tradeoff: "Fires only inside pulse reach with a clear line; fireControl reports the blocker otherwise." });
    }
    return options.length ? { options, meaning: "stage_actions inputs from this receiver's delivered evidence. Advice, not orders: retaining is valid when the assigned task outweighs them." } : null;
  }
function briefing(view, { publicOnly = false, ...context } = {}) {
    const s = view.source, receiver = view.scope === "receiver";
    if (!publicOnly && receiver) {
      const id = view.own[0]?.id;
      const directive = s.fleetDirective || {}, program = directive.program || {};
      const orders = deps.CaptainOrders.isContactWatch(program) && program.briefing ||
        (typeof program.orders === "string" ? program.orders : "");
      const assigned = directive.flight?.mode === "sequence" ? directive.flight.legs?.at(-1) : directive.flight;
      const protective = protectiveOptions(view);
      const state = ctx.situation(view);
      return { role: "ship captain", ...(state.mustSee ? { mustSee: state.mustSee } : {}), mission: { orders: s.captainTask?.compile ? { sameAs: "compileInput.orders" } : orders,
        ...(program.briefing ? { briefing: program.briefing } : {}),
        assignedGoal: ctx.pick(assigned, ["mode", "bodyId", "shipId", "contactId", "cargoId", "nodeId", "toLayer", "point", "layer",
          "offset", "until", "maxAgeSeconds", "positionTolerance", "velocityTolerance"]),
        directive: { kind: "officers", id, facet: "directive" } },
      authority: s.standingOrders?.authority ?? null, wakeReason: s.wakeReason || [],
      program: { responseIds: (s.standingOrders?.responses || []).map(r => r.id),
        optionIds: (s.standingOrders?.watch?.options || []).map(r => r.id),
        doctrineIds: (s.standingOrders?.doctrines || []).map(r => r.id),
        inspect: { kind: "officers", id, facet: "standing" } },
      ...(s.captainTask?.compile ? { compileInput: { orders: s.standingOrders?.orders ?? orders, source: "delivered standingOrders.orders" } } : {}),
      ...(protective ? { protectiveOptions: protective } : {}),
      detail: { own: { kind: "ship", id }, modules: { kind: "modules", id }, geometry: { kind: "map", facet: "bodies" } },
      state: { snapshotId: state.snapshotId, epoch: view.time, own: state.ships[0], contacts: state.contacts,
        contactHistory: state.contactHistory,
        survey: state.survey, ...ctx.pick(state, ["mobileCargo"]), notices: state.notices, omitted: state.omitted } };
    }
    if (!publicOnly && s.phase !== "deployment") return { role: "fleet commander",
      state: ctx.situation(view, { ...context, board: true }), ...(s.phase === "planning" ? { reviewQuestion: ctx.planningQuestion, lifecycle: ctx.orderLifecycle } : {}) };
    if (!publicOnly) return { role: "fleet commander",
      ...(view.publicRelicSites?.length ? { publicRelicSites: view.publicRelicSites,
        objectiveRules: ctx.rules(view, "objectives"), clock: s.clock } : {}),
      state: { snapshotId: ctx.snapshot(view), phase: s.phase, turn: s.turn, epoch: view.time,
        ...ctx.pick(s, ["timeLimit", "timeRemaining"]),
        ...(view.rules.signalPropagation === "instant-v1" ? { experiment: view.rules.experiment } : {}),
        ...(view.rules.signalStrategy ? { signalStrategy: view.rules.signalStrategy } : {}),
        commit: { submitted: !!s.submitted, resolving: !!s.resolving }, deployedShips: view.own.length },
      template: { meaning: view.rules.defaultFleetPreset === "fitted-proposal" ?
        "Fitted proposal for this budget, as a starting reference; no hardware purchased." : "Editable starting reference; no hardware purchased.",
        ...ctx.pick(s.plan, ["layer", "bearing", "heading", "speed", "arrivalGroups"]),
        ships: (s.plan?.ships || []).map(ship => ({ ...ctx.pick(ship, ["id", "name", "offset", "modules", "arrivalGroup"]),
          cost: Object.keys(ship.modules || {}).every(type => ctx.finite(s.costs?.[type])) ?
            Object.entries(ship.modules || {}).reduce((n, [type, count]) => n + count * s.costs[type], 0) : null })),
        next: { kind: "map", facet: "deployment" } },
      assembly: { ...ctx.assemblyBudget(view),
        optionalExamples: { kind: "map", facet: "catalogue" } } };
    const layers = s.layers || s.public?.layers || (s.layerScales ?? s.public?.layerScales)?.map((scale, layer) => ({ layer, scale })) || [];
    const rounded = n => ctx.finite(n) ? Number(n.toPrecision(6)) : null;
    const result = { role: receiver ? "ship captain" : "fleet commander",
      ...(view.rules.signalPropagation === "instant-v1" ? { experiment: view.rules.experiment } : {}),
      ...(view.rules.signalStrategy ? { signalStrategy: view.rules.signalStrategy } : {}),
      objective: receiver ? "Carry out the ship's delivered fleet directive." : ctx.secureSkirmish(s.scenario?.id) ?
        (s.side === s.scenario.defenderSide ? `Secure the relic on site: ${s.scenario.remainingSecureTime}s initial work remains; no edge flight.` :
          `Prevent on-site securing (${s.scenario.remainingSecureTime}s initial work) until ${s.scenario.timeLimit}s, or remove all opposing capture modules from play.`) :
        s.scenario?.id === "skirmish-v1" ?
        (s.side === s.scenario.defenderSide ? "Extract the single relic before the simulated limit." :
          "Prevent defender extraction until the simulated limit, or remove all opposing capture modules from play.") :
        `Extract ${s.objectives?.target ?? view.rules.victoryTarget ?? 2} of ${s.objectives?.total ?? view.rules.relicCount ?? 3} relics to win.`,
      ...(view.publicRelicSites?.length ? { publicRelicSites: view.publicRelicSites,
        objectiveRules: ctx.rules(view, "objectives"), harvest: ctx.pick(view.rules, ["excavationDwell", "captureDwell", "extractionStrength"]) } : {}),
      map: { epoch: view.time ?? 0, units: "Rounded layer-0 km; inspect map for exact ephemerides and layer-labelled gateway endpoints.",
        layers: layers.map(l => ctx.pick(l, ["layer", "scale", "outerRadius"])),
        bodyFields: ["id", "parentId", "x", "y", "radius"],
        bodies: view.bodies.map(b => [b.id, b.parentId ?? null, rounded(b.x), rounded(b.y), rounded(b.radius)]),
        gatewayRoutes: `Adjacent layers${layers.length ? ` ${Array.from({ length: layers.length }, (_, i) => layers.length - i - 1).join("↔")}` : ""}; normal gateways preserve local velocity. Cargo cannot translate.` } };
    if (ctx.finite(view.rules.timeLimit)) result.timeLimit = {
      seconds: view.rules.timeLimit, remaining: Math.max(0, view.rules.timeLimit - view.time),
      scoring: ctx.secureSkirmish(view.rules.scenario?.id) ? "Attacker wins at the limit unless the defender secures on site at or before it; no materiel tiebreak." :
        view.rules.scenario?.id === "skirmish-v1" ? "Attacker wins at the limit if the defender has not extracted." :
        "Extractions, then destroyed opponent hardware purchase points (each module ID once; warheads 0), else draw. Final tallies only." };
    if (!receiver && s.phase === "deployment") result.resources = { ...ctx.assemblyBudget(view), moduleCosts: s.costs || {},
      ...(view.rules.defaultFleetPreset ? { fleetPreset: view.rules.defaultFleetPreset } : {}),
      arrival: ctx.pick(s.arrival, ["layer", "speed", "maxSpeed", "radius", "bearing", "halfWidth", "legacyHalfWidth"]),
      ...(s.arrival?.placement?.phase ? { orbitalPlacement: ctx.pick(s.arrival.placement, ["bodyId", "radiusKm", "clearanceKm"]) } : {}),
      deploymentZones: s.deploymentZones,
      arrivalPlan: s.arrival?.placement?.phase ?
        "Private Layer-0 deployment. Set arrivalGroups[].entryBearing (or implicit plan.bearing) to the full-circle ring phase in world radians. Heading, speed and spacing are derived. For any own hull, override the ring with placement:{radiusKm,bearing,mode}; at most 15,000 km from the moon centre, outside public bodies with clearance, no overlaps. Modes: stationary, prograde, retrograde; initial velocity is moon-relative. Omit placement for the group ring." :
        s.scenario?.id === deps.OrdinaryRules.SKIRMISH_V3 ?
          "Only entryBearing is editable within the public ±π/4 arc. Inward speed, distance and hull spacing are scenario-fixed." :
        "Use arrivalGroups:[{id,entryBearing,heading,speed}] with exactly one arrivalGroup ID per ship. Entry lies inside your inclusive public ±π/4 arc; moving velocity is inward or tangent, speed 0..arrival.maxSpeed. Angles are radians modulo 2π. Legacy bearing/heading/speed is one implicit group with the same current arc and inward/tangential heading rules.",
      moduleRoles: Object.fromEntries(Object.entries({ drive: "thrust", sensor: "survey and contact evidence",
        capture: "one cargo slot per live module; extra slots do not speed excavation",
        shield: "directional defense", laser: "beam weapon", deceiver: "conceal/displace/jam hull returns",
        warhead: "finite explosive payload" }).filter(([type]) => Object.hasOwn(s.costs || {}, type))),
      operationLimits: ctx.pick(view.rules, ["surveyDwell", "captureAltitude", "captureSpeed", "excavationDwell", "captureDwell", "outerRadius"]),
      assembly: "Modules form ships; budget buys hardware, not hull grouping. " +
        (s.arrival?.placement?.fixed ? "This skirmish fixes defender orbital spawns and attacker distance, inward speed and spacing. Only attacker entry bearing is editable; deployment ignores other arrival geometry hints. " :
          "Arrival groups independently choose entry within the public arc and inward/tangential velocity. ") +
        "Assign every ship to one nonempty arrivalGroups ID via arrivalGroup; legacy bearing/heading/speed is one implicit group. The editable template is an unpurchased proposal, not deployed ships." };
    if (!receiver && s.phase === "deployment") result.resources.optionalExamples = {
      meaning: "Optional fixed-size example doctrines at this budget. Keep or build your own; follow the displayed budget policy.",
      examples: deps.Catalogue.index(s.costs, view.rules.budget),
      next: { kind: "map", facet: "catalogue" } };
    return result;
  }
function patternKit(bundle, formationKey, variants = []) {
    const nodes = new Map(bundle.nodes.map(n => [n.key, n])), roles = new Map(bundle.roles.map(r => [r.key, r]));
    const choices = new Map(variants.map(v => [v.path.join("/"), v])), total = {}, leaving = {}, slots = [];
    function count(key, detached) {
      for (const { kind, count } of roles.get(key).kit) {
        total[kind] = (total[kind] || 0) + count;
        if (detached) leaving[kind] = (leaving[kind] || 0) + count;
      }
    }
    function walk(node, key, path, inputs) {
      count(node.leadRole, path.length > 0);
      const formation = node.formations.find(f => f.key === (key || node.defaultFormation));
      for (const slot of formation.slots) {
        const member = node.members.find(m => m.key === slot.member), next = [...path, member.key];
        const child = member.part.kind === "node" ? nodes.get(member.part.node) : null;
        const role = roles.get(child?.leadRole ?? member.part.role), variant = choices.get(next.join("/"));
        slots.push({ ...slot, path: next, required: member.required, frame: formation.frame, inputs, approach: formation.approach, kit: role.kit });
        if (child) walk(child, variant?.formation, next, variant?.inputs);
        else count(role.key, true);
      }
    }
    const root = nodes.get(bundle.root);
    walk(root, formationKey, []);
    return { total, leaving, slots, leadKit: roles.get(root.leadRole).kit };
  }
    return {
      situationBoard, orderStatus, ownHullDecisions, strategicOverview, compactOverview,
      briefing, captureForecastReadiness, compactAgentPreview, compactReadiness,
      coordinationSummary, freshLaserBand, objectiveBasis, objectiveTiming, patternKit,
      payloadApproach, payloadEmissionSummary, preArmExposure, previewComparison, previewObjective,
      previewSummary, protectiveOptions, publicSurfaceStatus, readinessAssumptions, receiverPreview,
      rescueReadiness, routeExposure, routeSafety, routeThreatSummary, strikeDefensiveExposure,
      strikeRunout, terminalDecision, terminalReadiness, terminalWarning, trimStrikePreview,
    };
  }
  return { create };
});
