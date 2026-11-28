(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("./play-commands-core.js") : root.CbeamsPlayCommandsCore,
    typeof module === "object" && module.exports ? require("./captain-schema.js") : root.CbeamsCaptainSchema,
    typeof module === "object" && module.exports ? require("./captain-orders.js") : root.CbeamsCaptainOrders
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayCommands = api;
})(typeof globalThis === "object" ? globalThis : this, function (Core, CaptainSchema, Orders) {
  "use strict";
  const {
    moduleOrderPreview, moduleSettings, moduleOwner, mergeMission, ownerLabel, overrideModule,
    responseScope, responseAudit, responseWriteRoutes, expandShieldStagger,
    effectiveCaptainDirective, settingEffects, resetsModule
  } = Core;
  const ordersApi = () => Orders;
  function effectivePolicy(ship, { program = ship.captain?.program, patch, time } = {}) {
    const captain = ship.captain || {};
    const Orders = ordersApi();
    const classify = (p, compilation, installed = false) => Orders.programClass(p, { compilation, installed,
      conversation: ship.officerRouting?.mode === "captain-default" || ship.officerRouting?.available?.conversation === true && !!patch?.captain });
    const summary = (p, compilation, installed) => { const c = classify(p, compilation, installed);
      return { tier: c.tier, mode: { hold: "hold/no-captain", "md1-watch": "watch", "prose-pending-compile": "watch", deterministic: "reflex",
        "captain-default": "captain-default", core: "core" }[c.tier], reflexes: c.reflexes, options: c.options, wakes: c.wakes }; };
    const overrides = (type, id, field) => {
      const out = [{ owner: "commander", when: "next sealed order" }];
      if (type === "flight") out.push({ owner: "surface-safety-reflex", when: "public-surface braking envelope" });
      for (const r of program?.responses || []) {
        const change = type === "flight" ? r.orders?.flight || r.escape || r.evasion || r.cover?.withdrawal || r.laneClearance || r.launch || r.protectedTerminal || r.payloadDefense?.evade :
          r.orders?.moduleMissions?.[id]?.[field] ?? r.orders?.systems?.[type]?.[field] ??
            (r.protectedTerminal && (type === "sensor" && ["active", "groups"].includes(field) ||
              ["laser", "shield"].includes(type) && field === "enabled" ||
              type === "deceiver" && ["effect", "heading", "width", "mode", "concealBands", "projectBands", "groups"].includes(field)) ? true : undefined) ??
            (r.ranging && type === "sensor" && ["mode", "heading", "width", "active", "schedule", "groups"].includes(field) ? true : undefined) ??
            (r.cover && type === "shield" && ["enabled", "strategy", "mode", "heading"].includes(field) ? true : undefined);
        const scoped = (r.fireQuality || r.coldHunter) && responseScope(r, ship).get(`${type}.${field}`)?.moduleIds.has(id);
        if (change !== undefined && change !== null || scoped || type === "flight" && r.fireQuality?.lateral) out.push({
          owner: program?.entrySources?.responses?.[r.id] || "reflex", id: r.id,
          status: patch?.captain ? "staged-not-installed" : "installed",
          when: r.when, ...(r.shieldBelow ? { shieldBelow: r.shieldBelow } : {}),
          ...(r.secondsToEmpty ? { secondsToEmpty: r.secondsToEmpty } : {}),
          ...(r.cover ? { condition: type === "flight" ?
            `received fire; reserve <= ${r.cover.reserveFraction * 100}% or <= ${r.cover.reserveSeconds}s to reserve` :
            `received fire within ${r.cover.clearSeconds}s` } : {}),
          until: r.fireQuality ? `${r.fireQuality.duration}s settings/${r.fireQuality.lateral?.seconds || 0}s lateral; restore unchanged fields/prior flight clocks` :
            r.coldHunter ? "each own review; withhold when an authored gate fails; commander replaces program" :
            r.protectedTerminal ? "while the assigned strike is active; bounded jinks resume saved strike/clocks; newer flight cancels resume" :
            r.payloadDefense?.return && type === "flight" ? Orders.returnLabel(r.payloadDefense.return) :
            r.evasion && type === "flight" ? `${r.evasion.duration}s burn; restore prior flight/clocks unless superseded; cooldown ${r.evasion.cooldown}s, max ${r.evasion.maxCount}` :
            (r.cover || r.escape) && type === "flight" ? (r.cover?.return || r.escape?.return ? Orders.returnLabel(r.cover?.return || r.escape?.return) :
              r.cover?.resume ? `clear of received fire for ${r.cover.clearSeconds}s; resume saved flight only (clocks restart)` :
            Orders.returnLabel(null)) : "a later order replaces this setting; re-arming does not restore it" });
      }
      if (program?.mode !== "hold") for (const o of program?.watch?.options || []) {
        const change = type === "flight" ? o.change?.flight :
          o.change?.moduleMissions?.[id]?.[field] ?? o.change?.systems?.[type]?.[field];
        const template = type === "shield" && o.action?.verb === "shield-schedule" ||
          type === "flight" && ["evade", "break-off", "orbit", "intercept", "rendezvous", "tail", "rejoin", "screen", "resume-capture", "abandon-capture"].includes(o.action?.verb);
        if (change !== undefined && change !== null || template) out.push({
          owner: program.entrySources?.options?.[o.id] || "watch-option", id: o.id,
          status: patch?.captain ? "staged-not-installed" : "installed", when: o.precondition || o.chooseWhen });
      }
      if (program?.mode !== "hold" && (program?.watch || ship.officerRouting?.mode === "captain-default") &&
          (type === "flight" ? program?.authority?.flightModes?.length || ship.officerRouting?.mode === "captain-default" :
            program?.authority?.moduleMissions || program?.authority?.systems?.includes(type) ||
              ship.officerRouting?.mode === "captain-default"))
        out.push({ owner: "watch/captain", when: "eligible watch option immediately; captain after material wake + 5 s/tool round" });
      return out;
    };
    const setting = (value, type, id, field, hardware) => ({ value,
      owner: type !== "flight" ? moduleOwner(ship, hardware, field, patch, time) :
        patch?.flight !== undefined ? { kind: "commander", status: "staged-not-installed", at: time ?? null } :
          ship.flightOwner || { kind: "commander", at: captain.fleetDirective?.issuedAt ?? null },
      overrides: overrides(type, id, field) });
    const installed = { ...summary(captain.program, captain.compilation, true), at: captain.installedAt ?? null,
      compile: captain.compilation || { status: "installed" } };
    return { installed, moduleOrders: moduleOrderPreview(ship, patch || null, program), flight: setting(patch?.flight || ship.flight, "flight"),
      modules: (ship.inventory || []).filter(m => m.hp > 0 && ["shield", "laser", "sensor", "deceiver", "drive", "capture"].includes(m.type)).map(m => ({
        id: m.id, type: m.type, settings: Object.fromEntries(Object.entries(moduleSettings(ship, m, patch))
          .map(([field, value]) => [field, setting(value, m.type, m.id, field, m)])),
        ...(m.type === "drive" ? { controlledBy: "flight" } : {}) })),
      staged: patch ? { status: "not-installed", at: time ?? null,
        program: summary(patch.captain || captain.program, patch.captain ? undefined : captain.compilation, !patch.captain),
        changes: patch, compile: classify(patch.captain || captain.program, patch.captain ? undefined : captain.compilation, !patch.captain).compile } : null,
      pending: captain.pending ? { status: "not-applied", applyAt: captain.pending.applyAt,
        changes: captain.pending.orders } : null };
  }
  function effectiveOrderDiff(ship, { patch = null, program = patch?.captain || ship.captain?.program, time = null } = {}) {
    const Orders = ordersApi();
    const rows = [{ record: "hull", shipId: ship.id, status: patch ? "draft-not-installed" : "standing",
      flight: patch?.flight || ship.flight, flightOwner: patch?.flight ? "draft" : ownerLabel(ship.flightOwner),
      recovery: ship.captain?.flightRecovery ?? null,
      preserved: "Unwritten fields and clocks retained. Trigger writes apply only on firing; re-arm does not restore." }];
    const leaves = (value, prefix = "", out = {}) => {
      if (value && typeof value === "object" && Object.keys(value).length)
        for (const [key, child] of Object.entries(value)) leaves(child, prefix ? `${prefix}.${key}` : key, out);
      else out[prefix] = value;
      return out;
    };
    const changes = (before, after) => {
      const a = leaves(before || {}), b = leaves(after || {});
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
        .map(path => ({ path, before: a[path] ?? null, after: b[path] ?? null,
          operation: !Object.hasOwn(b, path) ? "remove" : !Object.hasOwn(a, path) ? "add" : "replace" }));
    };
    for (const m of ship.inventory || []) {
      const standing = moduleSettings(ship, m), mission = moduleSettings(ship, m, patch);
      const fields = leaves(mission), before = leaves(standing);
      const hull = leaves(mergeMission(ship.systems?.[m.type] || {}, patch?.systems?.[m.type] || {}));
      const directive = ship.captain?.fleetDirective;
      const baselineModule = { ...m, mission: directive?.moduleMissions?.[m.id] };
      const authored = directive ? leaves(moduleSettings({ ...ship, systems: directive.systems || {},
        inventory: [baselineModule] }, baselineModule)) : {};
      const group = (patch?.systems?.[m.type]?.groups || ship.systems?.[m.type]?.groups || []).find(g => g.moduleIds?.includes(m.id));
      rows.push({ record: "module", moduleId: m.id, type: m.type, operational: m.hp > 0,
        fields: Object.entries(fields).map(([path, value]) => ({ path, value,
          ...(directive ? { authored: authored[path] ?? null } : { authoredBaseline: "unavailable" }),
          owner: moduleOwner(ship, m, path.split(".")[0], patch, time),
          ownershipClass: (() => {
            const owner = moduleOwner(ship, m, path.split(".")[0], patch, time);
            return owner.kind === "commander" ? owner.status === "staged-not-installed" ? "commander-draft" : group ? "intentional-commander-group" :
              Object.hasOwn(m.mission || {}, path.split(".")[0]) ? "commander-module" : "commander-hull" :
              owner.kind === "rule" ? "rule" : owner.kind === "preset" ? "installed-preset" :
                ["captain", "response", "reflex", "decision", "reaction"].includes(owner.kind) ? "captain-amendment" : "other-owner";
          })(),
          ...(group ? { groupId: group.id } : {}),
          retainedOverride: JSON.stringify(value) !== JSON.stringify(hull[path]) &&
            JSON.stringify(value) === JSON.stringify(before[path]) })),
        changes: changes(standing, mission) });
    }
    for (const r of program?.responses || []) {
      rows.push({ record: "response", responseId: r.id,
        source: program.entrySources?.responses?.[r.id] || "reflex",
        trigger: Object.fromEntries(Object.entries(r).filter(([k]) =>
          ["when", "minHpLoss", "shieldBelow", "shieldBasis", "secondsToEmpty", "coverageBelow", "pressureSeconds", "contactBand", "heatAbove"].includes(k))),
        writes: leaves(r.orders || {}), dynamic: Object.fromEntries(
          ["evasion", "escape", "cover", "laneClearance", "launch", "ranging", "heatGuard", "payloadDefense", "protectedTerminal", "fireQuality", "coldHunter"].filter(k => r[k]).map(k => [k, r[k]])),
        footprint: [...responseScope(r, ship)].map(([path, row]) => ({ path, value: row.value, moduleIds: [...row.moduleIds] })),
        postTrigger: r.heatGuard ? `Same flight at rated power, clocks kept${r.heatGuard.fallback === "coast" ? "; coast if that cannot validate" : "; couldNot receipt if it cannot validate"}.` :
          r.evasion || r.laneClearance ? "Resume exact prior flight/clocks unless superseded; failed surface check enters forecasted hold with visible reason." :
          r.cover?.return || r.escape?.return ? `Departure: ${Orders.returnLabel(r.cover?.return || r.escape?.return)}.` :
          r.cover ? r.cover.resume ? "Resume prior flight after fire clears; surface rechecked." : `Departure: ${Orders.returnLabel(null)}.` :
          r.escape ? `Departure: ${Orders.returnLabel(null)}.` :
            r.launch ? "Ordinary strike completion/fuse; no automatic rejoin." : "Writes remain until recovery or newer edit.",
        resume: r.revert || null, rearm: r.rearm || "condition-clear (not restoration)" });
    }
    for (const audit of responseAudit(ship, program, patch)) rows.push({ record: "response-write", ...audit });
    for (const change of changes(ship.captain?.program, program)) rows.push({ record: "program-change", ...change });
    return rows;
  }
  function effectiveOrderTable(ship, { patch = null, program = patch?.captain || ship.captain?.program, time = null, staged = false,
    predicates = [], receipts = [] } = {}) {
    const { group: expanded, expansion } = expandShieldStagger(ship, patch);
    patch = expanded;
    const Orders = ordersApi(), live = (ship.inventory || []).filter(m => m.hp > 0);
    const { directive } = effectiveCaptainDirective(ship, patch ?? undefined, time);
    const systems = Object.fromEntries([...new Set([...Object.keys(ship.systems || {}), ...Object.keys(patch?.systems || {})])]
      .map(type => [type, mergeMission(ship.systems?.[type] || {}, patch?.systems?.[type] || {})]));
    const sensorPatch = patch?.systems?.sensor, cuePatched = Object.hasOwn(sensorPatch || {}, "targetId");
    const probe = { ...ship, systems, systemOwners: { ...ship.systemOwners,
      sensor: { ...ship.systemOwners?.sensor,
        ...(cuePatched ? { targetId: { kind: "commander" } } : {}),
        ...(sensorPatch?.groups || cuePatched ? { groups: { kind: "commander" } } : {}) } } };
    const protectedCues = CaptainSchema.commanderSensorCues(probe) || [];
    const unavailable = Orders.liveCoverage(program, ship).unavailable;
    const scopes = (program?.responses || []).map(r => [r, responseScope(r, ship)]);
    const routes = new Map((program?.responses || []).map(r => [r.id, responseWriteRoutes(ship, r, patch)]));
    const notices = [], rows = live.map(m => {
      const effective = moduleSettings(ship, m, patch), hull = systems[m.type] || {};
      const staggered = m.type === "shield" && expansion && Object.hasOwn(expansion.modules, m.id);
      const group = ["sensor", "deceiver"].includes(m.type) && hull.groups?.find(g => g.moduleIds?.includes(m.id));
      const writers = {}, shadows = {}, conditional = [], blocked = [];
      const authoredMission = directive.moduleMissions[m.id];
      const authored = moduleSettings({ systems: directive.systems }, { ...m,
        mission: overrideModule(m.type) && authoredMission ? { ...directive.systems[m.type], ...authoredMission } : authoredMission });
      for (const [field, value] of Object.entries(effective)) {
        const owner = moduleOwner(ship, m, field, patch, time);
        const module = !group && (Object.hasOwn(patch?.moduleMissions?.[m.id] || {}, field) ||
          !resetsModule(patch, m) && patch?.moduleMissions?.[m.id] !== null && Object.hasOwn(m.mission || {}, field));
        const scope = group ? `group:${group.id}` : module ? "module" : "hull";
        writers[field] = `${scope}/${ownerLabel(owner)}${owner.status === "staged-not-installed" ? "(draft)" : ""}`;
        if (scope !== "hull" && !(staggered && field === "schedule") && Object.hasOwn(hull, field) &&
            JSON.stringify(hull[field]) !== JSON.stringify(value)) {
          shadows[`hull.${field}`] = hull[field];
          if (Object.hasOwn(patch?.systems?.[m.type] || {}, field))
            notices.push({ code: "EFFECTIVE_SETTING_SHADOWED", moduleId: m.id, field, writer: writers[field],
              system: m.type, effective: value, owner,
              nextTrigger: scopes.filter(([, scope]) => [...scope].some(([path, write]) =>
                [`${m.type}.${field}`, `${m.type}.groups`].includes(path) && write.moduleIds.has(m.id)))
                .slice(0, 2).map(([r]) => ({ id: r.id, when: r.when })),
              message: `${m.id}: ${scope} shadows the drafted hull ${m.type}.${field}.`,
              recovery: group ? `Edit systems.${m.type}.groups entry '${group.id}', not the hull default.` :
                `Edit moduleMissions['${m.id}'] or reset this module override.` });
        }
        const original = authored?.[field];
        if (owner.kind !== "commander" && original !== undefined && JSON.stringify(original) !== JSON.stringify(value))
          shadows[`commander.${field}`] = original;
      }
      for (const effect of settingEffects(ship, m, patch).filter(e => e.owner.kind === "rule")) {
        shadows[`stored.${effect.field}`] = effect.stored;
        effective[effect.field] = effect.effective;
        writers[effect.field] = ownerLabel(effect.owner);
      }
      for (const [r, scope] of scopes) {
        const writes = [...scope].filter(([path, write]) => write.moduleIds.has(m.id) || m.type === "drive" && path === "flight");
        if (!writes.length) continue;
        const published = !patch?.captain && ship.captain?.responseState?.find(row => row.id === r.id);
        const state = !patch?.captain && (ship.captainReview?.responses?.[r.id] || published?.runtime);
        const predicate = predicates.find(p => p.id === r.id), receipt = receipts.find(p => p.id === r.id);
        conditional.push({ id: r.id, when: r.when, writes: Object.fromEntries(writes.map(([path, write]) => [path, write.value])),
          ...(routes.get(r.id)?.some(route => route.moduleId === m.id) ? {
            writeRoutes: routes.get(r.id).filter(route => route.moduleId === m.id).slice(0, 4) } : {}),
          admission: published?.readiness || "recheck-at-trigger",
          ...(predicate ? { now: { eligible: predicate.wouldFire, value: predicate.value, threshold: predicate.threshold,
            reason: predicate.reason || (predicate.met === false ? "condition-not-met" : predicate.wouldFire ? "eligible" : "current-value-unavailable") } } : {}),
          ...(receipt ? { lastReceipt: { evaluatedAt: receipt.evaluatedAt, evidenceAt: receipt.evidenceAt, ...receipt.decision } } : {}),
          ...Object.fromEntries(["shieldBelow", "secondsToEmpty", "minHpLoss", "coverageBelow", "pressureSeconds", "contactBand"]
            .filter(k => r[k] !== undefined).map(k => [k, r[k]])),
          ...(m.type === "drive" && (r.evasion || r.laneClearance || r.protectedTerminal || r.payloadDefense?.evade ||
              r.escape?.return || r.cover?.resume || r.cover?.return) ?
            { resumes: Orders.resumeSummary(ship, patch?.flight || patch?.captain ? {
              flight: patch.flight || ship.flight, progress: patch.flight ? undefined : ship.flightProgress } : undefined) } : {}),
          expiry: r.fireQuality ? `after ${r.fireQuality.duration}s (lateral: ${r.fireQuality.lateral?.seconds || 0}s); restore prior owned fields/flight clocks` :
            r.coldHunter ? "re-evaluate each own review; withhold when a gate fails; newer commander edits can replace the program" :
            r.ranging ? `after ${r.ranging.duration}s; restore prior owned fields` : r.revert || r.evasion || r.laneClearance ?
            "restore prior owned fields/flight clocks; revalidate surviving hardware" : "until newer write or explicit return" });
        let reason, recovery;
        const route = routes.get(r.id)?.find(row => row.moduleId === m.id && row.status === "shadowed");
        const hardware = unavailable.find(row => row.id === r.id);
        if (hardware) {
          reason = hardware.reason;
          recovery = "Retask with surviving hardware, restore the named hardware, or explicitly prune this response.";
        } else if (state?.schemaSuspension) {
          reason = "schema-suspended";
          recovery = state.schemaSuspension.recovery || "Correct the named suspended field; admission rechecks the corrected state.";
        } else if (state?.strikeSuspension) {
          reason = "strike-suspended";
          recovery = state.strikeSuspension.recovery || "Retain the objective; refresh the delivered target and validate a corrected strike branch.";
        } else if (route) {
          reason = "write-shadowed";
          recovery = route.recovery;
        } else if (r.ranging && !r.ranging.allowCueOverride && protectedCues.some(c => c.moduleId === m.id)) {
          reason = "commander-cue-protected";
          recovery = "Keep the commander cue, task an independent sensor group, or delegate ranging.allowCueOverride:true; schedule override alone cannot replace a cue.";
        } else if (r.ranging && !r.ranging.allowScheduleOverride && (hull.groups?.length || hull.schedule)) {
          reason = "sensor-schedule-protected";
          recovery = "Delegate ranging.allowScheduleOverride:true only if this temporary schedule override is intended.";
        }
        if (reason) {
          if (conditional.at(-1).now) Object.assign(conditional.at(-1).now, { eligible: false, reason });
          blocked.push({ id: r.id, reason, recovery, ...(route ? { owner: route.owner, gate: route.gate ?? null, proposed: route.proposed } : {}) });
          notices.push({ code: (route?.gate ?? reason) === "commander-cue-protected" ? "CAPTAIN_CUE_PROTECTED" : "CAPTAIN_WRITE_BLOCKED",
            moduleId: m.id, responseId: r.id, reason, message: `${m.id}: ${r.id} cannot write: ${reason}.`, recovery });
        }
      }
      for (const option of program?.watch?.options || []) {
        const writes = [...responseScope({ orders: option.change || {} }, ship)]
          .filter(([path, write]) => write.moduleIds.has(m.id) || m.type === "drive" && path === "flight")
          .map(([path, write]) => [path, write.value]);
        const required = option.action && Orders.actionAuthority(option.action);
        if (required && (required.systems.includes(m.type) || required.moduleSystems?.includes(m.type) ||
            m.type === "drive" && required.flightModes.length)) writes.push(["action", option.action]);
        if (writes.length) conditional.push({ id: option.id, when: "watch-choice", writes: Object.fromEntries(writes),
          admission: "choice, delivered binding and ordinary physical validation",
          condition: option.chooseWhen.slice(0, 160), ...(option.chooseWhen.length > 160 ? { conditionExcerpt: true } : {}) });
      }
      if (ship.captain?.pending?.orders) {
        const writes = [...responseScope({ orders: ship.captain.pending.orders }, ship)]
          .filter(([path, write]) => write.moduleIds.has(m.id) || m.type === "drive" && path === "flight")
          .map(([path, write]) => [path, write.value]);
        if (writes.length) conditional.push({ id: "pending-captain-amendment", when: "delayed-application",
          at: ship.captain.pending.applyAt, writes: Object.fromEntries(writes), admission: "unchanged source revision; not applied" });
      }
      const distinct = [...new Set(Object.values(writers))], flight = patch?.flight || ship.flight;
      return { moduleId: m.id, type: m.type,
        authored: m.type === "drive" ? { flight: directive.flight?.mode || "coast" } :
          Object.fromEntries(Object.keys(effective).map(field => [field, authored[field] ?? null])),
        effective: m.type === "drive" ? {
        flight: flight?.mode || "coast", ...(flight?.mode === "sequence" ? { legs: flight.legs.map(l => l.mode) } : {}) } : effective,
        writer: m.type === "drive" ? `flight/${patch?.flight ? "commander(draft)" : ownerLabel(ship.flightOwner)}` :
          distinct.length === 1 ? distinct[0] : writers,
        ...(Object.keys(shadows).length ? { shadows } : {}),
        ...(conditional.length ? { conditional } : {}), ...(blocked.length ? { blocked } : {}) };
    });
    rows.sort((a, b) => Number(!!b.blocked?.length || !!b.shadows) - Number(!!a.blocked?.length || !!a.shadows));
    const grouped = new Map();
    for (const n of notices) {
      const key = JSON.stringify([n.code, n.field, n.responseId, n.recovery]);
      if (!grouped.has(key)) grouped.set(key, { ...n, moduleIds: [] });
      grouped.get(key).moduleIds.push(n.moduleId);
    }
    const changed = patch && Object.keys(patch).some(k => k !== "shipIds");
    return { shipId: ship.id, at: time, status: staged || changed ? "draft-not-installed" : "installed", rows,
      notices: [...grouped.values()].map(n => ({ ...n, message: n.message.replace(n.moduleId, `${ship.id} (${n.moduleIds.length} modules)`),
        moduleIds: n.moduleIds.slice(0, 8), omittedModules: Math.max(0, n.moduleIds.length - 8), shipId: ship.id, blocking: false, mustSee: true,
        inspect: { kind: "ship", id: ship.id, facet: "captain-timeline" } })),
      ablatedModules: (ship.inventory || []).length - live.length,
      meaning: "One row per operational physical module. Writer names effective ownership; shadows retain the overridden value. Conditional writes require the named trigger and admission, not installation alone." };
  }
  const compose = (input, change, deploymentContext) => Core.compose(input, change, deploymentContext, Orders.projectAuthority);
  const projectTopology = (own, command = {}) => Core.projectTopology(own, command, Orders.projectAuthority);
  const api = { ...Core, compose, projectTopology, effectivePolicy, effectiveOrderDiff, effectiveOrderTable };
  Object.defineProperty(api, "deploymentPosition", {
    enumerable: true, configurable: true,
    get() { return Core.deploymentPosition; },
    set(value) { Core.deploymentPosition = value; },
  });
  return api;
});
