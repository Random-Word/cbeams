"use strict";
const Play = require("./play-state.js");

const summary = ({ id, title, leadId, formation, omissions, slots }) => ({
  id: String(id), title, leadId, formation, slots: slots.length, vacant: omissions.length,
});
const page = (rows, cursor, size = 8) => ({
  rows: rows.slice(cursor, cursor + size), count: rows.length,
  next: cursor + size < rows.length ? cursor + size : null,
});

function strikeSlots(view, strike, cursor) {
  const result = page(strike.slots, cursor, 4);
  const rows = result.rows.map(slot => {
    const liveReview = Play.activeStrikeSlotReview(view, strike, slot, view.own.find(s => s.id === slot.shipId), true);
    return {
      slotKey: slot.slotKey, shipId: slot.shipId, role: slot.role,
      status: slot.status, reason: slot.reason, statusAt: slot.statusAt,
      gate: {
        planned: { at: slot.arriveAt, toleranceSeconds: slot.toleranceSeconds, radiusKm: slot.gateRadiusKm,
          axisRad: slot.axisRad, axisToleranceRad: slot.axisToleranceRad, mark: slot.timedMark },
        forecast: slot.forecastGate ?? null, observed: slot.observedGate ?? null,
        ...(slot.timedMark?.kind === "objective-pass" ? { forecastPass: slot.forecastPass ?? null,
          observedPass: slot.observedPass ?? null } : {}),
        review: slot.gateReview ?? "not-recorded",
      },
      ...(slot.slotExecution ?? { terminal: { status: "unavailable" }, arming: { status: "unavailable" },
        expenditure: { status: "unavailable" }, fallback: { status: "unavailable" } }),
      ...(liveReview ? { liveReview } : {}),
    };
  });
  return { id: `strike:${strike.id}`, ...result, rows };
}

function inspect(view, { id, facet = "state", cursor = 0 }) {
  const rows = view.scope === "commander" ? view.source.patternInstances || [] : [];
  const strikes = view.scope === "commander" ? view.source.strikePlans || [] : [];
  const strikesSummary = ({ id, kind, arriveAt, slots }) => ({ id: `strike:${id}`, kind, arriveAt, slots: slots.length });
  const strikeId = typeof id === "string" && id.startsWith("strike:");
  if (id === undefined && facet === "state") return { ...page([...rows.map(summary), ...strikes.map(strikesSummary)], cursor),
    ...(view.source.strikePresets ? { strikePresets: view.source.strikePresets } : {}) };
  if (facet === "slots" && strikeId) {
    const strike = strikes.find(row => `strike:${row.id}` === id);
    if (strike) return strikeSlots(view, strike, cursor);
  }
  if (["intent", "assignments", "deviations"].includes(facet)) {
    const strike = strikes.find(row => `strike:${row.id}` === id || String(row.id) === id);
    if (strike) {
      if (facet === "intent") {
        const { slots, ...intent } = strike;
        return { ...intent, id: `strike:${strike.id}`, slots: slots.length, fallback: "end-role-coast", transitionResolutionSeconds: .5 };
      }
      const detail = strike.slots.filter(r => facet !== "deviations" || r.status !== "on-plan")
        .map(({ gateReview, slotExecution, ...assignment }) => assignment);
      return page(detail, cursor, 4);
    }
  }
  const row = strikeId ? null : rows.find(row => String(row.id) === id);
  if (!row) {
    const recovery = "Inspect pattern state without an id for retained own instances.";
    throw Object.assign(new Error("Pattern instance is unavailable in this scope."), {
      code: "INVALID_COMMAND", recovery,
      issues: [{ code: "PATTERN_INSTANCE", path: "id", message: recovery, recovery }],
      correctiveCall: { tool: "inspect", arguments: { kind: "pattern", facet: "state" } },
    });
  }
  if (facet === "slots") return page(row.slots, cursor);
  if (facet === "recall") {
    const departure = view.own.find(ship => ship.id === row.leadId)?.departureGate ?? null;
    return { id, leadId: row.leadId,
      departure: departure?.instance === row.id ? departure : null,
      ...page((row.grants || []).filter(g => g.recall).map(({ recipientPath, recall }) => ({ path: recipientPath, ...recall })), cursor) };
  }
  return { ...summary(row), omissions: row.omissions };
}

function libraryRows(bundle, facet, subject) {
  const byRole = facet === "kit" || facet === "conditions";
  const subjects = (byRole ? bundle.roles : bundle.nodes).map(row => row.key);
  if (subject !== undefined && !subjects.includes(subject)) return null;
  const selected = (byRole ? bundle.roles : bundle.nodes).filter(row => subject === undefined || row.key === subject);
  switch (facet) {
    case "kit": return selected.map(({ key, label, kit }) => ({ role: key, label, kit }));
    case "geometry": return selected.flatMap(({ key, leadRole, defaultFormation, formations }) =>
      formations.map(formation => ({ node: key, leadRole, defaultFormation, formation })));
    case "conditions": return [
      ...selected.flatMap(({ key: role, program }) => [
        { role, program: Object.fromEntries(Object.entries(program).filter(([field]) => field !== "rows" && field !== "doctrines")) },
        ...(program.rows || []).map(policy => ({ role, policy })),
        ...(program.doctrines || []).map(doctrine => ({ role, doctrine })),
      ]),
      ...(subject === undefined ? bundle.nodes.flatMap(({ key: node, coordinator }) =>
        (coordinator || []).map(dispatch => ({ node, dispatch }))) : []),
    ];
    case "permissions": return selected.flatMap(({ key: node, recall, members }) => [
      { node, recall }, ...members.map(({ key: member, part, required, link }) => ({ node, member, part, required, link })),
    ]);
  }
}

module.exports = { inspect, libraryRows };
