(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsWakeRules = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const MAX_RULES = 24;
  const SEVERITIES = Object.freeze(["any", "critical", "hull-lost"]);
  const EVENTS = Object.freeze(Object.fromEntries([
    ["own-material-damage", "combat", "Own material damage", { shipScoped: true, supportsSeverity: true, supportsCaptureOnly: true }],
    ["own-shield-depleting", "combat", "Own shields depleting", { shipScoped: true }],
    ["own-capture-hardware-lost", "combat", "Own capture hardware lost", { shipScoped: true }],
    ["drive-burnout", "combat", "Own drive burned out", { shipScoped: true, supportsCaptureOnly: true, defaultCaptureOnly: true }],
    ["reachable-contact", "contacts", "Reachable delivered contact", { shipScoped: true, supportsRange: true }],
    ["relic-scored", "objectives", "Relic scored"],
    ["relic-acquired", "objectives", "Own relic acquired", { shipScoped: true, bodyScoped: true }],
    ["relic-fix", "objectives", "Delivered relic fix", { bodyScoped: true }],
    ["cargo-fix", "objectives", "Delivered mobile cargo fix"],
    ["extraction-observed", "objectives", "Delivered extraction evidence", { bodyScoped: true }],
    ["extraction-state-changed", "objectives", "Own extraction state changed", { shipScoped: true, bodyScoped: true }],
    ["beacon-state-changed", "objectives", "Beacon state changed", { bodyScoped: true, defaultEnabled: false }],
    ["survey-evidence", "objectives", "Delivered survey evidence", { bodyScoped: true, defaultEnabled: false }],
    ["flight-plan-complete", "navigation", "Own flight plan completed", { shipScoped: true, supportsCaptureOnly: true, defaultEnabled: false }],
    ["flight-plan-failed", "navigation", "Own flight plan failed", { shipScoped: true }],
    ["translation-failed", "navigation", "Own translation failed", { shipScoped: true }],
  ].map(([id, category, label, options]) => [id, Object.freeze({ id, category, label, shipScoped: false,
    bodyScoped: false, supportsSeverity: false, supportsRange: false, supportsCaptureOnly: false, defaultEnabled: true,
    ...options })])));
  const record = (properties, required = []) => ({ type: "object", properties, additionalProperties: false, required });
  const list = (items, extra) => ({ type: "array", items, ...extra });
  const id = { type: "string", minLength: 1, maxLength: 48 };
  const bool = { type: "boolean" };
  const ids = list({ type: "string", minLength: 1 }, { uniqueItems: true });
  const ruleSchema = record({ id, event: { type: "string", enum: Object.keys(EVENTS) }, enabled: bool, once: bool,
    shipIds: ids, bodyIds: ids, minSeverity: { type: "string", enum: SEVERITIES }, captureOnly: bool,
    rangedOnly: bool, maxRangeKm: { type: "number", exclusiveMinimum: 0 }, label: { type: "string", maxLength: 80 } }, ["event"]);
  const patchSchema = { ...record({ resetDefault: bool, replace: list(ruleSchema),
    add: list(ruleSchema, { maxItems: MAX_RULES }), remove: list(id, { uniqueItems: true }),
    toggle: list(record({ id, enabled: bool }, ["id", "enabled"]), { maxItems: MAX_RULES }) }),
    description: "Private fixed-planning wake edits; inspect kind:wakes for own rules, filter support and wake budget. Reset, replace, remove, toggle, then add. Omission keeps standing rules." };
  const catalog = Object.freeze({
    columns: Object.freeze(["event", "category", "label", "filters", "defaultEnabled"]),
    events: Object.freeze(Object.values(EVENTS).map(({ id, category, label, defaultEnabled, shipScoped, bodyScoped,
      supportsSeverity, supportsRange, supportsCaptureOnly }) => Object.freeze([id, category, label,
      [shipScoped && "shipIds", bodyScoped && "bodyIds", supportsSeverity && "minSeverity",
        supportsRange && "rangedOnly/maxRangeKm", supportsCaptureOnly && "captureOnly"].filter(Boolean).join(","),
      defaultEnabled]))),
  });

  function defaultRules() {
    return Object.values(EVENTS).map(e => ({
      id: e.id, event: e.id, enabled: e.defaultEnabled, ...(e.defaultCaptureOnly ? { captureOnly: true } : {}),
    }));
  }
  const standingRules = (world, side) => world.planningSchedule?.[side]?.wakeRules ?? defaultRules();
  const validId = value => typeof value === "string" && value.trim().length > 0 && value.length <= id.maxLength;
  const fail = (path, message, code = "WAKE_RULE_PATCH") => {
    const recovery = "Inspect own wake rules, editable own hull IDs and public body IDs; correct the wakeRules patch and retry.";
    throw Object.assign(new Error(message), { code: "INVALID_COMMAND", recovery, issues: [{ code, path, message, recovery }] });
  };
  function closed(value, schema, path) {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, `${path} must be an object.`);
    for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties, key))
      fail(`${path}.${key}`, `Unknown wake field: ${key}.`);
  }
  function checkIds(value, allowed, path) {
    if (!Array.isArray(value) || new Set(value).size !== value.length)
      fail(path, `${path} must be an array of unique IDs.`);
    for (const [i, id] of value.entries()) {
      if (typeof id !== "string" || !id.trim() || allowed && !allowed.has(id))
        fail(`${path}[${i}]`, `${path} must name IDs from ${path.endsWith("shipIds") ? "your own fleet" : "the public map"}.`);
    }
  }
  function checkRule(rule, path, ships, bodies) {
    closed(rule, ruleSchema, path);
    if (typeof rule.event !== "string" || !Object.hasOwn(EVENTS, rule.event))
      fail(`${path}.event`, "Use an event from the closed commander wake catalog.");
    if (Object.hasOwn(rule, "id") && !validId(rule.id)) fail(`${path}.id`, "Rule ID must be 1–48 characters.");
    if (Object.hasOwn(rule, "label") && (typeof rule.label !== "string" || rule.label.length > 80))
      fail(`${path}.label`, "Rule label must be at most 80 characters.");
    for (const key of ["enabled", "once", "captureOnly", "rangedOnly"])
      if (Object.hasOwn(rule, key) && typeof rule[key] !== "boolean") fail(`${path}.${key}`, `${key} must be boolean.`);
    const event = EVENTS[rule.event];
    for (const [field, supported] of Object.entries({ shipIds: event.shipScoped, bodyIds: event.bodyScoped,
      minSeverity: event.supportsSeverity, captureOnly: event.supportsCaptureOnly,
      rangedOnly: event.supportsRange, maxRangeKm: event.supportsRange }))
      if (Object.hasOwn(rule, field) && !supported) fail(`${path}.${field}`, `${rule.event} does not support ${field}.`);
    if (Object.hasOwn(rule, "shipIds")) checkIds(rule.shipIds, ships, `${path}.shipIds`);
    if (Object.hasOwn(rule, "bodyIds")) checkIds(rule.bodyIds, bodies, `${path}.bodyIds`);
    if (Object.hasOwn(rule, "minSeverity") && !SEVERITIES.includes(rule.minSeverity))
      fail(`${path}.minSeverity`, "Use any, critical or hull-lost.");
    if (Object.hasOwn(rule, "maxRangeKm") && !(Number.isFinite(rule.maxRangeKm) && rule.maxRangeKm > 0))
      fail(`${path}.maxRangeKm`, "Maximum range must be a positive finite number of local kilometres.");
  }
  function copyRule(rule, id = rule.id) {
    return { enabled: true, ...rule, id, ...(rule.shipIds ? { shipIds: [...rule.shipIds] } : {}),
      ...(rule.bodyIds ? { bodyIds: [...rule.bodyIds] } : {}) };
  }
  function append(base, rows, path, reserved = []) {
    const used = new Set(base.map(r => r.id));
    for (const [i, rule] of rows.entries()) {
      if (rule.id === undefined) continue;
      if (used.has(rule.id)) fail(`wakeRules.${path}[${i}].id`, `Duplicate wake rule ID: ${rule.id}.`);
      used.add(rule.id);
    }
    for (const rule of reserved) if (rule.id !== undefined) used.add(rule.id);
    let serial = 1;
    return [...base, ...rows.map(rule => {
      if (rule.id !== undefined) return copyRule(rule);
      while (used.has(`wake-${serial}`)) serial++;
      const id = `wake-${serial++}`;
      used.add(id);
      return copyRule(rule, id);
    })];
  }
  function applyPatch(currentRules, patch) {
    let rules = patch.resetDefault ? defaultRules() : currentRules.map(r => copyRule(r));
    if (patch.replace) rules = append([], patch.replace, "replace", patch.add);
    const remove = new Set(patch.remove);
    const installed = new Set(rules.map(rule => rule.id));
    for (const id of remove) if (!installed.has(id)) fail("wakeRules.remove", `No wake rule named ${id} to remove.`);
    rules = rules.filter(r => !remove.has(r.id));
    const toggle = new Map((patch.toggle || []).map(r => [r.id, r.enabled]));
    for (const id of toggle.keys()) if (!rules.some(r => r.id === id)) fail("wakeRules.toggle", `No wake rule named ${id} to toggle.`);
    for (const rule of rules) if (toggle.has(rule.id)) rule.enabled = toggle.get(rule.id);
    rules = append(rules, patch.add || [], "add");
    if (rules.length > MAX_RULES) fail("wakeRules", `At most ${MAX_RULES} wake rules may stand at once.`);
    return rules;
  }
  function validatePatch(patch, { currentRules = defaultRules(), ownShipIds, bodyIds } = {}) {
    closed(patch, patchSchema, "wakeRules");
    if (Object.hasOwn(patch, "resetDefault") && typeof patch.resetDefault !== "boolean")
      fail("wakeRules.resetDefault", "resetDefault must be boolean.");
    const ships = ownShipIds && new Set(ownShipIds), bodies = bodyIds && new Set(bodyIds);
    for (const field of ["replace", "add", "remove", "toggle"]) {
      if (!Object.hasOwn(patch, field)) continue;
      const rows = patch[field], path = `wakeRules.${field}`;
      if (!Array.isArray(rows)) fail(path, `${field} must be an array.`);
      if (patchSchema.properties[field].maxItems !== undefined && rows.length > MAX_RULES)
        fail(path, `${field} accepts at most ${MAX_RULES} entries.`);
      const seen = new Set();
      for (const [i, row] of rows.entries()) {
        const entry = `${path}[${i}]`;
        if (field === "replace" || field === "add") checkRule(row, entry, ships, bodies);
        if (field === "toggle") {
          closed(row, patchSchema.properties.toggle.items, entry);
          if (typeof row.enabled !== "boolean") fail(`${entry}.enabled`, "Toggle requires boolean enabled.");
        }
        const id = field === "remove" ? row : row.id;
        if ((field === "toggle" || field === "remove") && !validId(id)) fail(entry, "A rule ID is required.");
        if (id !== undefined && seen.has(id)) fail(entry, `Duplicate wake rule ID: ${id}.`);
        if (id !== undefined) seen.add(id);
      }
    }
    return applyPatch(currentRules, patch);
  }
  function matchesRule(rule, cause, world) {
    if (rule.enabled === false || rule.event !== cause.reason ||
        rule.shipIds?.length && !rule.shipIds.includes(cause.shipId) ||
        rule.bodyIds?.length && !rule.bodyIds.includes(cause.bodyId)) return false;
    if (rule.minSeverity === "hull-lost" && cause.severity !== "hull-lost") return false;
    if (rule.minSeverity === "critical" && cause.severity !== "hull-lost" && cause.severeLoss !== true) return false;
    if (rule.captureOnly && !world.ships.find(s => s.id === cause.shipId && s.side === cause.side)
      ?.inventory.some(module => module.type === "capture")) return false;
    if (rule.rangedOnly && cause.ranged !== true) return false;
    if (rule.maxRangeKm !== undefined)
      return cause.ranged === true && Number.isFinite(cause.rangeKm) && cause.rangeKm <= rule.maxRangeKm;
    return true;
  }
  const matchingRules = (rules, cause, world) => rules.filter(rule => matchesRule(rule, cause, world));
  const qualifies = (world, cause) => standingRules(world, cause.side).some(rule => matchesRule(rule, cause, world));
  function pickupReference(ship, moduleId, time) {
    const pickup = ship.captureReceipts?.findLast(receipt => receipt.moduleId === moduleId);
    return { shipId: ship.id, moduleId, bodyId: pickup?.bodyId, at: pickup?.at ?? time };
  }

  function describeRule(rule) {
    return [rule.label || EVENTS[rule.event]?.label, rule.shipIds?.length && `hulls: ${rule.shipIds.join(", ")}`,
      rule.bodyIds?.length && `bodies: ${rule.bodyIds.join(", ")}`, rule.minSeverity !== "any" && rule.minSeverity,
      rule.captureOnly && "capture hulls", rule.rangedOnly && "ranged only",
      rule.maxRangeKm && `within ${rule.maxRangeKm} km`, rule.once && "one shot", rule.enabled === false && "off"]
      .filter(Boolean).join(" · ");
  }
  function counts(rules) {
    const enabled = rules.filter(rule => rule.enabled !== false).length;
    return { enabled, disabled: rules.length - enabled, total: rules.length };
  }
  const gridIndex = (time, width) => Math.floor(time / width + 1e-9);
  const nextMark = (time, width) => (gridIndex(time, width) + 1) * width;
  const rowStop = row => Math.min(row.nextSyncAt, row.scheduledWakeAt ?? Infinity, row.execution.wakeAt ?? Infinity);
  function createSchedule(sides, width) {
    return Object.fromEntries(sides.map(side => [side, { awaiting: true, sideTurn: 0, lastDecisionAt: 0,
      nextSyncAt: width, scheduledWakeAt: null, gridIndex: 0, midWindowWakes: 0, wakeRules: defaultRules() }]));
  }
  function nextStop(world, sides) {
    const schedule = world.planningSchedule;
    if (!schedule) return Infinity;
    let stop = Infinity;
    for (const side of sides) {
      const row = schedule[side];
      if (row?.execution) stop = Math.min(stop, rowStop(row));
    }
    return stop;
  }
  function settleGrid(row, index) {
    if (row.gridIndex !== index) { row.gridIndex = index; row.midWindowWakes = 0; }
  }
  function beginRuns(world, seconds, { fixedPlanningWindow: width, minimumCommanderWindow: quantum }, reports) {
    for (const [side, row] of Object.entries(world.planningSchedule)) {
      if (!row.awaiting) continue;
      const request = world.rolloutRequests?.[side] ?? { duration: seconds, windows: 1 };
      const flyby = request.duration === quantum;
      row.nextSyncAt = (gridIndex(world.time, width) + (flyby ? 1 : request.windows)) * width;
      row.scheduledWakeAt = flyby ? nextMark(world.time, quantum) : null;
      row.awaiting = false;
      row.execution = { startTime: world.time, request, ownCauses: [], wakeAt: null,
        initialHP: reports.ownHardware(world, side), report: reports.start(world, side) };
      reports.beginFireControl(world, side);
    }
    delete world.rolloutRequests;
  }
  function batch(world, causes, rules, sides) {
    const index = gridIndex(world.time, rules.fixedPlanningWindow);
    for (const side of sides) settleGrid(world.planningSchedule[side], index);
    for (const cause of causes) {
      const row = world.planningSchedule[cause.side];
      if (row?.execution) considerWake(world, row, cause, rules);
    }
    return world.phase === "complete" || world.time >= nextStop(world, sides) - 1e-8 ? causes : [];
  }
  function considerWake(world, row, cause, { minimumCommanderWindow: quantum, fixedPlanningWindow: width, maxMidWindowWakes }) {
    const run = row.execution;
    run.ownCauses.push(cause);
    if (!Object.hasOwn(EVENTS, cause.reason) && cause.reason !== "own-physical-change") return;
    // Disabling a mid-window trigger leaves the ordinary sync review intact.
    const matched = matchingRules(row.wakeRules ??= defaultRules(), cause, world);
    const at = Math.max(cause.at ?? world.time, world.time);
    const snapAt = Math.max(row.lastDecisionAt + quantum, Math.ceil((at - 1e-9) / quantum) * quantum);
    const gridEnd = Math.ceil((at - 1e-9) / width) * width;
    const wakeAt = matched.length && snapAt < gridEnd && row.midWindowWakes < maxMidWindowWakes ? snapAt : gridEnd;
    if (wakeAt < gridEnd && wakeAt <= (run.wakeAt ?? Infinity)) {
      const originalAt = cause.originalEventAt ?? cause.snappedFrom ?? cause.at ?? world.time;
      if (wakeAt !== run.wakeAt) {
        run.wakeTriggerAt = originalAt;
        run.triggeredWakeRuleIds = [];
        run.consumedWakeRuleIds = [];
      } else run.wakeTriggerAt = Math.min(originalAt, run.wakeTriggerAt ?? Infinity);
      const triggered = run.triggeredWakeRuleIds ??= [], consumed = run.consumedWakeRuleIds ??= [];
      for (const rule of matched) {
        if (!triggered.includes(rule.id)) triggered.push(rule.id);
        if (rule.once && !consumed.includes(rule.id)) consumed.push(rule.id);
      }
    }
    run.wakeAt = Math.min(run.wakeAt ?? Infinity, wakeAt);
  }
  function materialStopCauses(world, causes, sync) {
    const latest = new Map();
    for (const cause of causes) if (qualifies(world, cause) || sync && cause.reason === "flight-plan-complete")
      // Summarize the worsening tier; every original notice remains in rollout.notices.
      latest.set(`${cause.side}:${cause.shipId}:${cause.reason}:${cause.moduleId || ""}`, cause);
    return [...latest.values()];
  }
  function openBoundary(row, reason) {
    const { triggeredWakeRuleIds, consumedWakeRuleIds } = row.execution;
    if (reason !== "mid-window-wake" || !triggeredWakeRuleIds?.length) return {};
    if (consumedWakeRuleIds.length) row.wakeRules = row.wakeRules.filter(rule => !consumedWakeRuleIds.includes(rule.id));
    return { triggeredWakeRules: triggeredWakeRuleIds,
      ...(consumedWakeRuleIds.length ? { consumedWakeRules: consumedWakeRuleIds } : {}) };
  }
  function finishRuns(world, { fixedPlanningWindow: width, minimumCommanderWindow: quantum }, sync, reports, options) {
    const terminal = world.phase === "complete", index = gridIndex(world.time, width);
    const finalHP = new Map(world.ships.flatMap(s => s.inventory.map(m => [m.id, m.hp])));
    for (const row of Object.values(world.planningSchedule)) {
      const run = row.execution;
      settleGrid(row, index);
      if (!run || !terminal && world.time < rowStop(row) - 1e-8) continue;
      const { startTime, request, ownCauses } = run;
      const plannedEnd = row.scheduledWakeAt ?? row.nextSyncAt;
      const notices = ownCauses.map(({ side, ...notice }) => notice);
      const causes = materialStopCauses(world, ownCauses, sync);
      const flyby = row.scheduledWakeAt !== null && Math.abs(row.scheduledWakeAt - world.time) < 1e-6;
      const reason = terminal ? "match-complete" : sync ? "sync-grid" : flyby ? "brief-flyby" : "mid-window-wake";
      const message = { "match-complete": "The match reached a terminal outcome.", "sync-grid": "Own planning resumed at the shared sync grid.",
        "brief-flyby": "Own requested brief-flyby review.", "mid-window-wake": "Own delivered evidence called for a mid-window review." }[reason];
      if (!terminal && world.time < plannedEnd - 1e-8 && request.windows > 1)
        options?.onContinuationStop?.({ turn: world.turn, time: world.time, causes });
      row.lastAdvance = { startTime, endTime: world.time, requestedDuration: request.duration * request.windows,
        agreedDuration: plannedEnd - startTime, defaultDuration: width, actualDuration: world.time - startTime,
        minimumCommanderWindow: quantum, shortenedByAgreement: false, interrupted: world.time < plannedEnd - 1e-8,
        windowDuration: request.duration, authorizedWindows: request.windows,
        windowsCompleted: index - gridIndex(startTime, width),
        windowsExecuted: Math.ceil(world.time / width - 1e-9) - gridIndex(startTime, width),
        stopReason: reason, ...(reason === "mid-window-wake" && Number.isFinite(run.wakeTriggerAt) ?
          { originalEventAt: run.wakeTriggerAt } : {}), causes: terminal ? [{ reason, message }] :
          [...causes.map(({ side, ...cause }) => cause), { reason, message }], notices,
        deferred: ownCauses.filter(c => Number.isFinite(c.at) && c.at < world.time - 1e-8 && qualifies(world, c))
          .map(({ side, ...c }) => ({ ...c, deferredBy: c.at < startTime + quantum ? "minimum-commander-window" :
            sync ? "sync-grid" : "sixty-second-tick", deliveredAt: world.time })), ...openBoundary(row, reason) };
      row.turnReport = { ...run.report, startTime, endTime: world.time, hardwareLoss: reports.hardwareLoss(run.initialHP, finalHP) };
      row.awaiting = true; row.sideTurn++; row.lastDecisionAt = world.time; row.scheduledWakeAt = null;
      if (!sync && !terminal) row.midWindowWakes++;
      delete row.execution;
    }
  }
  return { MAX_RULES, EVENTS, SEVERITIES, patchSchema, catalog, defaultRules, standingRules, validatePatch, applyPatch,
    matchesRule, matchingRules, describeRule, counts, pickupReference, nextMark, createSchedule, nextStop, batch, beginRuns, finishRuns };
});
