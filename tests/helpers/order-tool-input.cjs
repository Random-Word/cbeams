"use strict";

const { quickPresets } = require("../../captain-orders.js");

// Scenario fixtures use canonical engine orders. Render those fixtures as user-tool actions
// at the call site so assertions still exercise the published schemas and decision handlers.
function missionRows(missions) {
  return Object.entries(missions).map(([moduleId, settings]) => {
    if (settings === null) return { moduleId, kind: "reset" };
    const kind = settings.mode === "capture" ? "capture" :
      ["mode", "targetId", "targets", "firePolicy", "priority"].some(key => Object.hasOwn(settings, key)) ? "laser" : "shield";
    return { moduleId, kind, settings };
  });
}
function programSource(value) {
  if (Array.isArray(value)) return value.map(programSource);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => item !== undefined &&
    !["entrySources", "compiled", "authoritySource"].includes(key)).map(([key, item]) =>
    [key, key === "moduleMissions" && item && typeof item === "object" && !Array.isArray(item) ? missionRows(item) : programSource(item)]));
}
function hullActions(patch) {
  const { flight, flightPreset, systems, moduleMissions, briefing, resetModuleMissions,
    captain, messages, separations, ...other } = patch;
  const actions = [];
  if (flight) { const { mode: action, ...args } = flight; actions.push({ action, ...args }); }
  if (flightPreset) {
    const { kind, ...args } = flightPreset;
    actions.push({ action: kind === "evasive" ? "evasive-preset" : kind, ...args });
  }
  if (systems) for (const [kind, settings] of Object.entries(systems)) actions.push({ action: kind === "laser" ? "fire" : kind, settings });
  if (moduleMissions) for (const mission of missionRows(moduleMissions)) actions.push({ action: "module", mission });
  if (resetModuleMissions) actions.push({ action: "reset-module-kind", kinds: resetModuleMissions });
  if (briefing !== undefined) actions.push({ action: "brief", briefing });
  for (const fields of messages || []) actions.push({ action: "message", ...fields });
  for (const fields of separations || []) actions.push({ action: "separate", ...programSource(fields) });
  for (const [key, setting] of Object.entries(other)) actions.push({ action: key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), setting });
  return actions;
}
function changes({ shipId, shipIds, ships, patch, hold, continue: continued, rollout, reconfigure, reset, replaceStaged }) {
  const fleet = (reconfigure || []).map(({ kind: action, ...args }) => ({ action, ...programSource(args) }));
  if (rollout) fleet.push({ action: "rollout", ...rollout });
  if (reset) fleet.push({ action: "reset" });
  const rows = fleet.length ? [{ actions: fleet }] : [];
  if (patch && Object.keys(patch).length) rows.push({ hulls: shipIds || ships || [shipId], actions: hullActions(patch) });
  if (continued?.length) rows.push({ hulls: continued, actions: [{ action: "continue", ...(replaceStaged ? { replaceStaged } : {}) }] });
  for (const item of hold || []) {
    const { shipIds: hulls, ...purpose } = typeof item === "string" ? { shipIds: [item] } : item;
    rows.push({ hulls, actions: [{ action: "hold", ...purpose, ...(replaceStaged ? { replaceStaged } : {}) }] });
  }
  return rows;
}
async function gameEdit(tools, args, readTools) {
  if (tools.assemble) {
    const { snapshotId, draftId, plan, doctrineId, reset } = args;
    const fit = plan && { ...plan, ships: plan.ships.map(({ systems: _, ...ship }) => ship) };
    if (fit?.arrivalGroups) for (const key of ["bearing", "heading", "speed", "layer"]) delete fit[key];
    return tools.assemble.call({ snapshotId, ...(draftId === undefined ? {} : { draftId }),
      ...(fit ? { action: "fit", plan: fit, ...(reset ? { replace: true } : {}) } : doctrineId ? { action: "preset", doctrineId } :
        { action: reset ? "reset" : "use-current" }) });
  }
  const { snapshotId, draftId, patch, shipId } = args;
  if (patch?.captain) {
    const { captain, ...rest } = patch;
    const staged = args.reset || Object.keys(rest).length ? await gameEdit(tools, { ...args, patch: rest }, readTools) : null;
    const activeId = staged?.draftId ?? draftId;
    const binding = { snapshotId, ...(activeId === undefined ? {} : { draftId: activeId }) };
    await tools.open_program_editor.call(binding);
    return readTools().edit_program.call({ ...binding, hulls: [shipId], replacement: programSource(captain) });
  }
  const encoded = changes(args);
  return tools.orders.call({ stage: true, snapshotId, ...(draftId === undefined ? {} : { draftId }),
    ...(encoded.length ? { changes: encoded } : {}) });
}
async function gameProgram(tools, { snapshotId, draftId, ships, briefing, preset, params, ...program }, readTools) {
  const binding = { snapshotId, ...(draftId === undefined ? {} : { draftId }) };
  const presets = (Array.isArray(preset) ? preset : preset ? [preset] : []).map(name => {
    const fields = Array.isArray(preset) ? params?.[name] : params;
    return { name, ...(fields === undefined ? {} : { params: fields }) };
  });
  if (Object.keys(program).length || presets.some(({ name, params }) => params !== undefined || !quickPresets.includes(name))) {
    await tools.open_program_editor.call(binding);
    return readTools().edit_program.call({ ...binding, hulls: ships,
      program: programSource({ ...program, ...(briefing === undefined ? {} : { briefing }), ...(presets.length ? { presets } : {}) }) });
  }
  const actions = briefing === undefined ? [] : [{ action: "brief", briefing }];
  for (const preset of presets) actions.push({ action: "preset", ...preset });
  return tools.orders.call({ ...binding, stage: true, changes: [{ hulls: ships, actions }] });
}
async function gameSeal(tools, args) {
  if (args.changes || args.repairId !== undefined || !args.command && !args.edits) return tools.orders.call(args);
  const { turn, command, edits, ...binding } = args;
  const rows = (edits || command?.groups || []).flatMap(row => {
    const { shipIds, patch, briefing, ...rest } = row;
    return changes({ shipIds, patch: { ...patch || rest, ...(briefing === undefined ? {} : { briefing }) } });
  });
  const { groups, reconfigure, ...commandFields } = command || {};
  const { snapshotId } = binding.snapshotId ? binding : await tools.situation.call({});
  const encoded = [...changes({ reconfigure }), ...rows];
  return tools.orders.call({ ...commandFields, ...binding, snapshotId,
    ...(args.command ? { replaceDraft: true } : {}), ...(encoded.length ? { changes: encoded } : {}) });
}
const shipStage = (tools, { reset, ...orders }) => tools.stage_actions.call({
  changes: reset ? [{ action: "reset" }] : hullActions(orders),
});
async function shipRevise(tools, program, readTools) {
  if (!readTools().revise_watch) await tools.open_program_editor.call({});
  return readTools().revise_watch.call({ program: programSource(program) });
}

function scriptedGame({ tools, readTools = () => tools, ...input }) {
  const catalogue = () => {
    const real = readTools(), wrapped = { ...real };
    if (wrapped.orders) wrapped.orders = { ...real.orders, call: args => gameSeal(real, args) };
    Object.defineProperties(wrapped, {
      draft_edit: { value: { call: args => gameEdit(real, args, readTools) } },
      set_captain_orders: { value: { call: args => gameProgram(real, args, readTools) } },
    });
    return wrapped;
  };
  return { ...input, tools: catalogue(), readTools: catalogue };
}

function gameRuntime(runtime) {
  return (dir, options) => runtime(dir, { ...options, ...(options?.provider ? {
    provider: { ...options.provider, run: (input, budget) => options.provider.run(scriptedGame(input), budget) },
  } : {}) });
}

module.exports = { gameEdit, gameProgram, gameSeal, shipStage, shipRevise, scriptedGame, gameRuntime };
