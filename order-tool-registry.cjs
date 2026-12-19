"use strict";

const Commands = require("./play-commands.js");
const Catalogue = require("./fleet-catalogue.js");
const S = require("./closed-tool-schema.cjs");
const { record, list, enumeration, choice } = S;
const { forRegistry } = require("./tool-recovery.cjs");
const PatternSchema = require("./pattern-schema.js");
const SquadronSchema = require("./squadron-schema.js");

const id = { type: "string", minLength: 1, maxLength: 256 };
const flag = { type: "boolean" };
const ids = (min = 1, max = 256) => ({ ...list(id, min, max), uniqueItems: true });
const coreNames = Object.freeze({ commander: "edit_actions", captain: "stage_actions",
  deployment: "assemble", open: "open_program_editor", program: "edit_program", watch: "revise_watch" });
const patch = Commands.editPatch.properties;
const canonicalProgram = Commands.captain.properties, programFields = Commands.setCaptainOrders.properties;
const { permits, permittedTemplate, capability } = Commands;
const { presets: presetNames, validateOperationalResponse } = require("./captain-orders.js");
const text = { type: "string", minLength: 1, maxLength: 2000 };
const immutableProgramFields = new Set(["entrySources", "compiled", "authoritySource"]);
const units = "Units: km, local km/s, radians, simulated seconds; power is a rated fraction.";
const trajectory = "Timed legs use duration; goal legs in a sequence require timeout. Put the same active capture first, then escape, to depart after pickup without restarting capture. IDs come from your own observations.";
const doctrineLogging = "JS: use s.log(message,key?) or patch.log (string or {message,key?}) for own-side decision notes, not orders. Two entries per run; 300s for identical text, 30s per key and 5s overall unless orders change (identical text still waits); six per hull per turn. Preview emits none.";
const descriptions = Object.freeze({
  edit_actions: `Stage hull or fleet edits without sealing. captain authors briefings/presets/responses/doctrines/watches; ftl-transit chains gateways; escape without heading picks an outward departure. ${trajectory} ${units}`,
  stage_actions: `Stage own-hull edits. Use reset alone to discard edits. ${trajectory} ${units}`,
  assemble: `Stage the complete fleet fit or a public preset after deployment_strategy. Validate and record fleet_fit before sealing. ${units}`,
  open_program_editor: "Open advanced program authoring for this decision. Does not stage or submit an order.",
  edit_program: `Stage captain programs. Prepared responses act first (withdraw-on-fire opens range; escape-on-pickup departs on cargo). Check officers rehearsal for conflicts. Nothing installs until seal. ${doctrineLogging} ${units}`,
  revise_watch: `Stage an own-watch amendment within existing authority. Give compatible MD-1 options different axes so one review can select them together. Submit separately. ${doctrineLogging} ${units}`,
  list_patterns: "List up to eight own library heads. Non-launchable kits include why. Follow next for more.",
  inspect_pattern: "Read a facet of an exact own library revision. Non-launchable kits include why. Follow next for more.",
  save_pattern: "Save a typed workshop bundle to the selected pattern. Use expectedRevision:0 to create in an unbound workshop. Non-launchable kits include why.",
  preview_pattern: "Review only. Strike: use powered warhead hulls, a delivered track and a gate window. Omit draftId only without a draft. Entry evidence cannot predict returns or fusing. sensorDueAt differs from entry and arming. Check awaitingOrders. For support, next stages both edits; stageAsIs keeps the original.",
  stage_pattern: "Stage reviewed patterns, roles, recalls, releases or aborts. Quick strikes can start a draft. Re-preview after participant edits. Validate then seal.",
  preview_encounter: "Compare drive peaks and coasts for timed groups at a public planet/moon (ephemeris, auto gateways) or fresh same-layer ranged track (constant velocity). Map axes: x,y km from center, vx,vy relative km/s at NOW + after + offsetSeconds (.05 s steps). Include current draftId if any. No edits.",
  stage_encounter: "Stage exact preview_encounter flights only. Same snapshot and draft revision. Validate then seal.",
  stage_link_order: "Stage a granted template from ship/pattern. Cue requires an own delivered ranged contact ID. Submit separately.",
  configure_squadron: "Stage an own squadron edit. Omit id to create; shipIds infers roles, members sets them. Blocks own routine reactions. The default escalation:captain sends plan exceptions to the leader for MD-1 review or Luna fault recovery. Blocks patch by ID or unique type. New custom blocks require params.source. Validate and seal normally.",
  list_squadron_playbooks: "List playbooks, blocks and triggers. Filter by one playbook or block for exact defaults or parameters.",
  submit_decision: "Submit one squadron decision. Omit fields to retain the current configuration.",
});
const heldFields = Commands.edit.properties.hold.items.anyOf.find(s => s.properties).properties;
const omit = (source, names) => Object.fromEntries(Object.entries(source).filter(([key]) => !names.includes(key)));
const has = (v, name) => Object.hasOwn(v, name);

function taggedRecords(key, variants) {
  return { type: "object", required: [key], anyOf: variants.map(({ type: _, required, ...branch }) => ({
    ...branch, required: required.filter(field => field !== key),
  })) };
}

function commandError(path, message, fields = {}) {
  const recovery = fields.recovery || "Correct the named action and submit again. Nothing changed.";
  throw Object.assign(new Error(message), { code: "INVALID_COMMAND", correctable: true, recovery,
    issues: [{ code: "INVALID_ACTION", path, message, recovery, ...fields }] });
}

function targetVariant(schema, targetRequired = false) {
  const { properties, required } = schema;
  const mode = properties.mode.const;
  const targetKeys = {
    capture: ["bodyId", "cargoId"], strike: ["contactId", "cargoId"], intercept: ["contactId", "cargoId"],
    rendezvous: ["bodyId", "shipId"], station: ["shipId", "bodyId", "contactId"],
  }[mode];
  if (!targetKeys) return schema;
  const pairs = targetKeys.flatMap((first, i) => targetKeys.slice(i + 1).map(second => ({ required: [first, second] })));
  const mustChoose = targetRequired || mode === "station" || mode === "rendezvous";
  return { ...record(properties, required), not: choice(pairs),
    ...(mustChoose ? choice(targetKeys.map(key => ({ required: [key] }))) : {}),
    description: `Choose one of ${targetKeys.join(", ")}.${mustChoose ? "" : " Omit to retain the standing target."}` };
}

function makeNormalizer(authority, surface = false) {
  const memo = new WeakMap();
  const allowed = (action, kind) => !authority || permits(authority, action, kind);
  const flightAllowed = mode => allowed("flight", mode);
  const systemAllowed = kind => kind === "surfaceAvoidance" ? surface : allowed("system", kind);
  const surfaceSetting = authority && !authority.surfaceAvoidance ? { const: true, description: "Re-enable collision avoidance." } :
    Commands.systems.properties.surfaceAvoidance;
  const missionAllowed = kind => permits(authority, "mission", kind);
  const resetKinds = capability.moduleResetKinds.filter(kind => permits(authority, "resetKind", kind));
  const responseAllowed = (name, operand) => capability.responses[name]?.operationalOperands?.includes(operand) ||
    Commands.permittedResponse(authority, name, operand);
  const narrowList = (field, admitted) => {
    const values = field.items.enum.filter(value => admitted.includes(value));
    return values.length ? { ...field, items: enumeration(...values) } : { type: "array", maxItems: 0 };
  };
  const allowMissions = capability.moduleMissionKinds.some(missionAllowed);
  const templates = capability.templates.filter(row => permittedTemplate(row, authority));
  const flightVariants = schema => schema.oneOf.flatMap(node => node.oneOf || [node])
    .filter(node => flightAllowed(node.properties.mode.const) &&
      (node.properties.mode.const !== "sequence" || !authority || authority.flightModes?.some(mode => mode !== "sequence" && flightAllowed(mode))))
    .map(node => targetVariant(node));
  const missionRows = choice([
    ...Object.entries(capability.moduleMissionSettings).flatMap(([kind, schema]) => !missionAllowed(kind) ? [] :
      (schema.anyOf || [schema]).map(s => record({ moduleId: id, kind: enumeration(kind),
        settings: kind === "capture" ? targetVariant(s, true) : s }))),
    ...(allowMissions ? [record({ moduleId: id, kind: enumeration("reset") })] : []),
  ]);
  const delegated = Commands.delegatedBounds(authority?.evasion);
  const tighten = (fields, path, limit) => {
    const [key, ...rest] = path, field = fields[key] || (rest.length ? {} : { type: "number" });
    return { ...fields, [key]: rest.length ? { ...field, properties: tighten(field.properties || {}, rest, limit) } :
      { ...field, ...(limit.minimum !== undefined ? { minimum: Math.max(field.minimum ?? -Infinity, limit.minimum) } : {}),
        ...(limit.maximum !== undefined ? { maximum: Math.min(field.maximum ?? Infinity, limit.maximum) } : {}) } };
  };
  const burnFields = (fields, bounds) => Commands.authoredBurnBounds(authority?.evasion, bounds)
    .reduce((out, { path, maximum }) => tighten(out, path, { maximum }), fields);
  function visit(node) {
    if (node === null || typeof node !== "object") return node;
    if (memo.has(node)) return memo.get(node);
    let result;
    if (node === Commands.flight || node === Commands.delegatedFlight || node === Commands.leg)
      result = taggedRecords("mode", flightVariants(node).map(visit));
    else if (node === Commands.moduleMissions) result = list(visit(missionRows), 1, 256);
    else if (node === Commands.actionTemplate) result = taggedRecords("verb", templates.map(row => visit(row.schema)));
    else if (Array.isArray(node)) result = node.map(visit);
    else {
      let properties;
      if (node.properties) {
        properties = Object.fromEntries(Object.entries(node.properties).filter(([name, value]) => {
          if (immutableProgramFields.has(name)) return false;
          if (name === "captainFlightLock" && authority) return false;
          if (name === "impactBodyId" && (!surface || authority)) return false;
          if (name === "surfaceAvoidance" && !surface) return false;
          if (node === Commands.preparedResponse && !responseAllowed(name)) return false;
          if (name === "flight" && (value === Commands.flight || value === Commands.delegatedFlight)) return flightVariants(value).length > 0;
          if (value === Commands.actionTemplate) return templates.length > 0;
          if (name === "systems" && value === Commands.systems) return Object.keys(value.properties).some(systemAllowed);
          if (name === "moduleMissions" && value === Commands.moduleMissions) return allowMissions;
          if (name === "resetModuleMissions" && value === Commands.resetModuleMissions) return resetKinds.length > 0;
          if (name === "separations") return allowed("separate");
          if (name === "messages") return allowed("communicate");
          return node !== Commands.systems || systemAllowed(name);
        }).map(([name, value]) => [name, name === "resetModuleMissions" && resetKinds.length !== value.items.enum.length ?
          { ...value, items: enumeration(...resetKinds) } :
          node === Commands.systems && name === "surfaceAvoidance" ? visit(surfaceSetting) : visit(value)]));
      }
      if (node.additionalProperties && typeof node.additionalProperties === "object")
        throw new Error("Unconverted variable keys in closed order schema.");
      const constraints = ["type", "minItems", "maxItems", "uniqueItems", "minimum", "maximum",
        "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern"];
      result = Object.fromEntries(constraints.filter(k => has(node, k)).map(k => [k, node[k]]));
      if (has(node, "const")) result.enum = [node.const];
      else if (node.enum) result.enum = node.enum;
      if (node.items) result.items = visit(node.items);
      if (properties) Object.assign(result, record(properties, (node.required || []).filter(key => has(properties, key))));
      else if (node.type === "object" && !node.oneOf && !node.anyOf) Object.assign(result, record({}));
      else if (node.required) result.required = node.required;
      if (node.anyOf || node.oneOf) {
        // The canonical validator accepts either matching branch, including overlapping legacy forms.
        result.anyOf = (node.anyOf || node.oneOf).map(visit);
        if (!properties && node.type === "object") delete result.type;
      }
      if (node.dependencies) {
        result.dependencies = node.dependencies;
        for (const [field, keys] of Object.entries(node.dependencies)) for (const key of [field, ...keys])
          result.properties[key] = { ...result.properties[key], description: node.properties[key].description };
      }
      if (node === Commands.systems.properties.laser) {
        result.properties.firePolicy = { ...result.properties.firePolicy,
          description: 'Use standard for automatic targeting. To select eliminate, include mode:"track" and one explicit delivered targetId.' };
        result.if = { required: ["firePolicy"], properties: { firePolicy: enumeration("eliminate") } };
        result.then = { required: ["mode", "targetId"], properties: { mode: enumeration("track"), targetId: id } };
      }
      if (node.not) result.not = visit(node.not);
      if (node.not && node.description) result.description = node.description;
      if (authority && node === Commands.captain.properties.authority) {
        const fields = result.properties;
        fields.flightModes = narrowList(fields.flightModes, authority.flightModes || []);
        fields.systems = narrowList(fields.systems, authority.systems || []);
        for (const flag of ["moduleMissions", "amendOrders", "communicate", "separate", "dock"])
          if (!permits(authority, flag)) fields[flag] = { enum: [false] };
        if (authority.moduleSystems) result.allOf = [{ anyOf: [
          { not: { properties: { moduleMissions: { enum: [true] } }, required: ["moduleMissions"] } },
          { required: ["moduleSystems"], properties: { moduleSystems: narrowList(fields.moduleSystems, authority.moduleSystems) } },
        ] }];
        if (authority.evasion) {
          result.if = { required: ["flightModes"], properties: { flightModes: { type: "array", minItems: 1 } } };
          result.then = { required: ["evasion"], properties: { evasion: { required: Object.keys(delegated), properties: delegated } } };
        }
      }
      if (authority && node === Commands.preparedResponse) {
        result.properties.when = enumeration(...node.properties.when.enum.filter(event =>
          Object.entries(capability.responses).every(([kind, row]) => row.event !== event || responseAllowed(kind))));
        for (const [kind, row] of Object.entries(capability.responses)) {
          const field = result.properties[kind];
          if (!field || !row.operands) continue;
          const denied = Object.keys(row.operands).filter(operand => !responseAllowed(kind, operand));
          if (!denied.length) continue;
          if (kind === "shieldFacing") result.properties[kind] = enumeration(...field.enum.filter(value => !denied.includes(value)));
          else result.properties[kind] = { ...field, properties: Object.fromEntries(Object.entries(field.properties)
            .flatMap(([key, schema]) => !denied.includes(key) ? [[key, schema]] : schema.type === "boolean" ? [[key, { enum: [false] }]] : [])) };
        }
        if (authority.evasion) {
          const evasion = result.properties.evasion;
          if (evasion) {
            const budget = evasion.properties.budget;
            const bounded = Object.entries(delegated).reduce((fields, [field, limit]) =>
              tighten(fields, [field], limit), budget.properties);
            result.properties.evasion = { ...evasion,
              properties: { ...evasion.properties, budget: { ...budget, properties: bounded } },
              if: { required: ["budget"] },
              then: { properties: burnFields({}, Commands.evasionBurn) } };
          }
          const payload = result.properties.payloadDefense;
          if (payload && payload.properties.evade.enum?.[0] !== false) {
            result.properties.payloadDefense = { ...payload,
              if: { required: ["evade"], properties: { evade: enumeration(true) } },
              then: { properties: burnFields({}, Commands.payloadBurn) } };
          }
        }
      }
    }
    memo.set(node, result);
    return result;
  }
  return { visit, mission: visit(missionRows), flightVariants, allowMissions, resetKinds, surface, surfaceSetting };
}

function missionSettings(row, path, inventories, authority) {
  for (const inventory of inventories || []) {
    const matches = kind => (row.kind === "reset" || kind === row.kind) && permits(authority, "mission", kind);
    const result = Commands.resolveOwnModule(inventory, row.moduleId, { accepts: matches });
    if (!result.module)
      commandError(`${path}.moduleId`, "Choose an owned, authorized module ID of the specified kind.",
        { code: "INVALID_OWN_MODULE", alternatives: result.alternatives().slice(0, 16) });
  }
  return row.kind === "reset" ? null : row.settings;
}

function canonicalize(input, path, inventories, authority) {
  if (Array.isArray(input)) return input.map((item, index) => canonicalize(item, `${path}[${index}]`, inventories, authority));
  if (!input || typeof input !== "object") return input;
  const excess = Commands.burnExcess(input.evasion, input.evasion?.budget, Commands.evasionBurn);
  if (excess) commandError(`${path}.evasion.${excess.path.join(".")}`,
    `Value exceeds this response's ${excess.field} (${excess.maximum}).`, { maximum: excess.maximum });
  return Object.fromEntries(Object.entries(input).map(([field, value]) => {
    if (field === "separations") return [field, value.map((child, i) => decodeSeparation(child, `${path}.${field}[${i}]`, inventories, authority))];
    if (field !== "moduleMissions" || !Array.isArray(value)) return [field, canonicalize(value, `${path}.${field}`, inventories, authority)];
    const seen = new Set();
    return [field, Object.fromEntries(value.map((row, i) => {
      if (seen.has(row.moduleId)) commandError(`${path}.moduleMissions[${i}].moduleId`, "Task a module at most once in this list.");
      seen.add(row.moduleId);
      return [row.moduleId, missionSettings(row, `${path}.moduleMissions[${i}]`, inventories, authority)];
    }))];
  }));
}

function decodeSeparation({ orders, ...child }, path, inventories, authority) {
  const maps = inventories?.map(inventory => new Map(child.moduleIds.map(id => [id, inventory.get(id)])));
  return { ...child, ...(orders ? { orders: canonicalize(orders, `${path}.orders`, maps, authority) } : {}) };
}

function action(name, variants, apply) {
  const schemas = (Array.isArray(variants) ? variants : [variants]).map(schema => {
    return { ...schema, ...record({ action: enumeration(name), ...schema.properties }, ["action", ...schema.required]) };
  });
  return { name, schemas, apply };
}

const set = (target, key, value, path, conflict = key) => {
  if (has(target, key)) commandError(path, `This batch already sets ${conflict}. Stage one value.`);
  target[key] = value;
};
const system = (out, kind, value, path) => {
  const slot = ((out.patch.systems ||= {})[kind] ||= {});
  for (const [k, v] of Object.entries(value)) set(slot, k, v, path, `${kind}.${k}`);
};
const resolveFlight = (out, key, value, path) => {
  if (has(out.patch, "flight") || has(out.patch, "flightPreset")) commandError(path, "Choose one flight or one sequence for a hull.");
  set(out.patch, key, value, path);
};

function flightActions(n) {
  const groups = new Map();
  for (const variant of n.flightVariants(Commands.flight)) {
    const { mode, ...fields } = variant.properties;
    if (!groups.has(mode.const)) groups.set(mode.const, []);
    const schema = n.visit({ ...variant, ...record(fields, variant.required.filter(k => k !== "mode")) });
    groups.get(mode.const).push(schema);
  }
  return [...groups].map(([mode, variants]) => action(mode, variants,
    (out, fields, path) => resolveFlight(out, "flight", { mode, ...fields }, path)));
}

function physicalActions(n, { systems = Object.keys(Commands.systems.properties), moduleMissions = true,
  resetKinds = capability.moduleResetKinds } = {}) {
  return [
    ...flightActions(n),
    ...systems.filter(kind => kind !== "surfaceAvoidance" && has(Commands.systems.properties, kind)).map(kind =>
      action(kind === "laser" ? "fire" : kind, record({ settings: n.visit(Commands.systems.properties[kind]) }),
        (out, { settings }, path) => system(out, kind, settings, path))),
    ...(n.surface ? [action("collision-avoidance", record({ enabled: n.visit(n.surfaceSetting) }),
      (out, { enabled }, path) => set((out.patch.systems ||= {}), "surfaceAvoidance", enabled, path))] : []),
    ...(moduleMissions ? [action("module", record({ mission: n.mission }), (out, { mission }, path) => {
      if (out.missions.has(mission.moduleId))
        commandError(`${path}.mission.moduleId`, "Task a module at most once per hull in a batch.");
      out.missions.set(mission.moduleId, { mission, path: `${path}.mission` });
    })] : []),
    ...(resetKinds.length ? [action("reset-module-kind", record({ kinds: { ...n.visit(Commands.resetModuleMissions),
      items: enumeration(...resetKinds), minItems: 1, uniqueItems: true } }),
    (out, { kinds }, path) => set(out.patch, "resetModuleMissions", kinds, path))] : []),
  ];
}

const presetVariants = n => presetNames.map(name => record({ name: enumeration(name),
  params: n.visit(Commands.presetParametersFor(name)) }, ["name"]));
function addPreset(target, { name, params }, path) {
  if (has(target, name) || Object.keys(target).length >= 4)
    commandError(path, "Choose up to four distinct captain presets for the addressed hulls.");
  target[name] = params ?? {};
}
function canonicalPresets(presets) {
  const selection = Object.keys(presets);
  if (!selection.length) return {};
  return { preset: selection.length === 1 ? selection[0] : selection,
    params: selection.length === 1 ? presets[selection[0]] : presets };
}
function authoredProgramFields(n) {
  const fields = omit(programFields, ["snapshotId", "draftId", "ships", "preset", "params", "options", "wakeWhen", "points"]);
  return { ...n.visit(record(fields, [])).properties,
    presets: { ...list(choice([enumeration(...presetNames), ...presetVariants(n)]), 1, 4),
      description: `Choose up to four distinct presets. ${S.captainPresetsExample} Add params to an object entry for tuning.` } };
}
function authoredProgram(program, path, inventories) {
  const parameters = Object.create(null);
  const { presets = [], ...authoring } = canonicalize(program, path, inventories);
  for (const [i, preset] of presets.entries())
    addPreset(parameters, typeof preset === "string" ? { name: preset } : preset, `${path}.presets[${i}]`);
  return { ...authoring, ...canonicalPresets(parameters) };
}
function inlineCaptain(n) {
  const fields = omit(authoredProgramFields(n), ["orders"]);
  const full = { ...record(fields, []), "x-object-discovery":
    `Inline captain policy: briefing, presets, reflex responses, JS doctrines, MD-1 watch and authority. Pair JS with watch.options on distinct axes, such as doctrine and target, for one atomic decision. ${S.captainPresetsExample} A briefing alone leaves standing policy unchanged.` };
  // Exact proposals may include ID-keyed maps that the authored schema represents as rows.
  const proposal = { type: "string", description: "Copy the exact proposedProgram JSON text from inspect officers." };
  return action("captain", [record({ program: full }), record({ proposedProgram: proposal })], (out, { program, proposedProgram }, path) => {
    if (proposedProgram !== undefined) {
      let parsed;
      try { parsed = JSON.parse(proposedProgram); }
      catch { commandError(`${path}.proposedProgram`, "Copy the exact proposedProgram JSON text from inspect officers."); }
      Commands.validate(parsed, Commands.captain, `${path}.proposedProgram`);
      const { compiled, ...policy } = parsed;
      if (compiled && compiled.policyHash !== require("./captain-schema.js").policyHash(policy)) parsed = policy;
      set(out, "captain", { proposedProgram: parsed }, path, "inline captain program");
      return;
    }
    if (!Object.keys(program).length) commandError(`${path}.program`, "Supply a briefing, preset, response, doctrine, watch or hold mode.");
    set(out, "captain", { program, path }, path, "inline captain program");
  });
}
function commanderActions(n) {
  const recipes = Commands.preset.oneOf.map(schema => {
      const { kind, ...fields } = schema.properties;
      return action(kind.const, n.visit(record(fields, schema.required.filter(k => k !== "kind"))),
        (out, value, path) => resolveFlight(out, "flightPreset", { kind: kind.const, ...value }, path));
  });
  return [
    ...physicalActions(n), ...recipes,
    ...["sensorCue", "pruneCaptain", "resolveShadows"].map((key, index) =>
      action(["sensor-cue", "prune-captain", "resolve-shadows"][index],
        record({ setting: n.visit(patch[key]) }), (out, { setting }, path) => set(out.patch, key, setting, path))),
    action("continue", record({ replaceStaged: flag }, []), (out, value, path) =>
      set(out, "ack", { continue: true, ...value }, path, "hold or continue")),
    action("hold", [
      record({ replaceStaged: flag }, []),
      record({ ...n.visit(record(omit(heldFields, ["shipIds"]), ["purpose"])).properties, replaceStaged: flag }, ["purpose"]),
    ], (out, value, path) => {
      const { replaceStaged, ...purpose } = value;
      if (has(purpose, "reviewAfterSeconds") && has(purpose, "untilTurn"))
        commandError(path, "Choose reviewAfterSeconds or untilTurn for this reserve.");
      set(out, "ack", { hold: purpose, replaceStaged }, path, "hold or continue");
    }),
    inlineCaptain(n),
  ];
}

function fleetActions(n, fixed) {
  return [
    ...Commands.reconfigure.items.oneOf.map(({ properties: { kind, ...fields }, required }) => {
      const schema = n.visit(record(fields, required.filter(k => k !== "kind")));
      if (kind.const === "separate") schema.properties.childId = fields.childId;
      return action(kind.const, schema,
        (out, value, path) => out.reconfigure.push({ kind: kind.const, ...canonicalize(value, path) }));
    }),
    action("rollout", record({ duration: fixed ? enumeration(60, 600) : { type: "integer", minimum: 60 },
      ...(fixed ? { continueWindows: Commands.command.properties.continueWindows } : {}) }, ["duration"]),
    (out, value, path) => set(out, "rollout", value, path)),
    action("reset", record({}), (out, value, path) => set(out, "reset", true, path)),
  ];
}

function indexActions(entries) {
  return { union: taggedRecords("action", entries.flatMap(e => e.schemas)), apply: new Map(entries.map(e => [e.name, e.apply])) };
}

function toPatch(out, inventories, authority) {
  const result = out.patch;
  if (out.missions.size)
    result.moduleMissions = Object.fromEntries([...out.missions].map(([id, { mission, path }]) => [id, missionSettings(mission, path, inventories, authority)]));
  return result;
}
const newHullEdit = () => ({ patch: {}, program: {}, missions: new Map() });

function actionExample(value, issues) {
  const first = issues[0], location = first.parts.slice(0, -1);
  const laser = location.reduce((parent, key) => parent?.[key], value);
  if (location.at(-1) === "settings" && laser?.firePolicy === "eliminate" &&
      issues.every(issue => ["mode", "targetId"].includes(issue.parts.at(-1)))) {
    const example = structuredClone(value);
    const settings = location.reduce((parent, key) => parent[key], example);
    if (typeof laser.targetId === "string" && laser.targetId.length) settings.mode = "track";
    else settings.firePolicy = "standard";
    return example;
  }
  const actionable = issues.filter(issue => !issue.missing);
  if (actionable.length !== 1 || !actionable[0].unknown) return;
  const issue = actionable[0], field = issue.parts.at(-1);
  const targets = issue.allowedFields?.filter(key => ["bodyId", "cargoId", "contactId", "shipId", "nodeId"].includes(key));
  if (!["timeout", "timeoutSeconds", "durationSeconds"].includes(field) && !(field === "targetId" && targets?.length === 1)) return;
  const parts = issue.parts.slice(0, -1), input = structuredClone(value);
  const parent = parts.slice(0, -1).reduce((v, k) => v?.[k], input);
  const old = parent?.[parts.at(-1)];
  if (!old) return;
  const canonical = field === "targetId" ? targets[0] : field === "durationSeconds" ? "duration" : "timeout";
  if (field !== canonical && has(old, canonical)) return;
  if (field !== canonical) {
    old[canonical] = old[field];
    delete old[field];
    if (issue.allowedFields?.includes(canonical)) return input;
  }
  if (canonical !== "timeout" ||
      !["capture", "translate", "orbit", "rendezvous", "strike", "intercept", "waypoint", "station", "crash-translate", "breach-intercept"].includes(old.action)) return;
  const { action: mode, ...fields } = old;
  parent[parts.at(-1)] = { action: "sequence", legs: [{ mode, ...fields }] };
  return input;
}

function tool(name, rawSchema, decode, example) {
  const inputSchema = S.wire(rawSchema);
  const validate = args => S.validate(args, inputSchema, { tool: name, example });
  return { name, description: descriptions[name], inputSchema, validate,
    decode: (args, scope) => decode(validate(args), scope), decodeValidated: decode };
}

const patternKey = PatternSchema.jsonSchema.$defs.Key;
const patternId = { type: "string", minLength: 36, maxLength: 36,
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" };
const natural = (minimum, maximum = Number.MAX_SAFE_INTEGER) => ({ type: "integer", minimum, maximum });
const memberPath = list(patternKey, 1, 2);
const addressedSlot = { type: "string", maxLength: 65, pattern: "^[a-z][a-z0-9_-]{0,31}(/[a-z][a-z0-9_-]{0,31})?$" };
const patternFacet = enumeration("kit", "geometry", "conditions", "permissions");
// Native function discovery requires an explicit object root even for closed object variants.
const patternChoice = options => ({ type: "object", ...choice(options) });
const patternCursor = natural(0);
const patternSerial = natural(1);
const keep = args => args;
const squadronFields = SquadronSchema.MUTATION_SCHEMA.oneOf[0].properties;
const { type: _blockType, params: _blockParams, ...squadronBlockFields } = squadronFields.blocks.items.oneOf[0].properties;
const builtInSquadronBlock = record({ ...squadronBlockFields, type: enumeration(...Object.keys(SquadronSchema.BLOCK_CATALOG)
  .filter(type => type !== "custom" && type !== "ew-screen")),
  params: { type: "object", additionalProperties: choice([{ type: "boolean" }, { type: "number" }, id, { type: "null" }]) },
}, ["type"]);
const squadronBlock = { type: "object", oneOf: [builtInSquadronBlock,
  SquadronSchema.blockPatchSchema.oneOf.find(row => row.properties.type.const === "ew-screen"),
  SquadronSchema.blockPatchSchema.oneOf.find(row => row.properties.type.const === "custom")] };
const customSquadronAPI = {
  example: "(sq) => ({ orders: { [sq.leader.id]: { sensor: { active: Boolean(sq.target) } } } })",
  source: "One synchronous function. No clock, randomness, I/O or reflection. Fuel: 4,000/run and 40,000 per squadron per simulated second; call depth 64. Use for/of and ordinary array methods. On error no block writes apply.",
  sq: {
    metadata: "id, name, time, phase, phaseElapsed; params is the config object, state is this block's saved JSON.",
    members: "leader, eligible members, allMembers (alive); each: id, role, isLeader, layer, x, y, vx, vy, speed, linkStatus, flightLocked, damageFraction, shieldFraction, carrying, has and live modules by kind, systems (sensor, deceiver, laser, shield), flightMode, and sensorHealth (excluded, measuredNoise, contributing, conflicting, unpaired).",
    evidence: "objective (resolved public body, own hull, point or delivered contact); target and contacts from the leader's delivered picture only: id, address, kind, layer, x/y/vx/vy, bearing, bearingSigma, range, positionSigma, velocitySigma, age, suspect. Unknown geometry is null. bodies and current-layer gateways are public. salvo summarizes the last launch.",
    helpers: "bearing(a,b) in radians; distance(a,b) in km; offset(anchor,bearingRad,distanceKm) gives x/y/vx/vy/layer; role(name) filters allMembers; keep() preserves a field; log(message,key?) adds a private note.",
  },
  result: {
    orders: "By eligible ship ID. Fields: flight, sensor, deceiver, laser, shield. Each may be {keep:true}. Sensor excludeFromFusion quarantines that hull's passive rays without turning off local sensing or active ranging. Flight: waypoint, intercept, coast, escape, translate, capture. Deceiver: automatic conceal can protect a same-layer ally; displace uses a signed offset cap in radians; project emits passive phantom bands from self. Priority, overrides and delivery still apply.",
    salvo: "{targetId,shipIds?,vanguardLeadSeconds?,armRangeKm?,arriveAfterSeconds?,coastSeconds?}. Use a delivered ranged contact, eligible powered warhead hulls, and at most one clock.",
    setPhase: "Defined phase ID, effective after this review.",
    state: "Optional replacement JSON object; max four levels, 16 total keys, 2048 UTF-8 bytes. Omit to keep prior state.",
    log: "Optional string or {message,key?}. Shared with sq.log: two per run, 160 characters/message and 48/key, deduplicated and capped.",
    noOp: "Return null or undefined for no orders.",
  },
};
function squadronDecision(phases) {
  return tool("submit_decision", record({ setPhase: enumeration(...phases), setObjective: squadronFields.objective,
    patchBlocks: list(squadronBlock, 1, 24), enabled: flag }, []), keep);
}
function planningSquadrons() {
  const { BLOCK_CATALOG, PLAYBOOKS } = SquadronSchema;
  const { members, leaderId, name, playbook, objective, phases, activePhase, reviewSeconds, enabled, reassign } = squadronFields;
  const blocks = Object.keys(BLOCK_CATALOG), books = Object.keys(PLAYBOOKS);
  const configure = tool("configure_squadron", record({ snapshotId: { ...id, maxLength: 2048 }, draftId: id,
    op: enumeration("upsert", "remove", "set-phase"), id, phase: id, name, shipIds: ids(1, 64), members, leaderId,
    playbook, objective, phases, activePhase, escalation: enumeration("deterministic", "captain", "hold"), reviewSeconds, enabled, reassign,
    blocks: list(squadronBlock, 1, 24),
  }, ["snapshotId", "op"]), keep);
  const catalog = tool("list_squadron_playbooks", record({ playbook: enumeration(...books), block: enumeration(...blocks) }, []),
    ({ playbook, block }) => {
      if (playbook && block) commandError("input", "Use one catalog filter at a time.");
      if (playbook) return { playbook, ...PLAYBOOKS[playbook] };
      if (block) return { block: BLOCK_CATALOG[block], ...(block === "custom" ? { api: customSquadronAPI } : {}) };
      return {
        playbooks: Object.fromEntries(books.map(id => [id, PLAYBOOKS[id].blocks.map(row => row.type)])),
        blocks: Object.fromEntries(blocks.map(type => {
          const { layer, defaultRoles, params } = BLOCK_CATALOG[type];
          return [type, [layer, defaultRoles, Object.keys(params)]];
        })),
        blockColumns: ["layer", "defaultRoles", "parameters"],
        triggers: squadronBlockFields.when.properties.type.enum,
      };
    });
  return { [configure.name]: configure, [catalog.name]: catalog };
}
function libraryPatterns({ writable = false } = {}) {
  const tools = {
    list_patterns: tool("list_patterns", record({ cursor: patternId, limit: natural(1, 8) }, []), keep),
    inspect_pattern: tool("inspect_pattern", record({ id: patternId, rev: patternSerial, facet: patternFacet,
      subject: patternKey, cursor: patternCursor }, ["id", "rev", "facet"]), keep),
  };
  if (writable) {
    const { $schema: _, $defs: human, ...bundle } = PatternSchema.jsonSchema;
    const { authoring, ...role } = human.Role.properties;
    const defs = { ...human, Role: { ...human.Role, properties: role },
      Node: { ...human.Node, properties: { ...human.Node.properties, choose: list(false, 0, 0) } },
      Frame: choice(human.Frame.anyOf.filter(branch => branch.properties.kind.enum[0] !== "contactBearing")) };
    delete defs.VariantRule;
    tools.save_pattern = tool("save_pattern", {
      ...record({ expectedRevision: natural(0), bundle }), $defs: defs,
    }, keep);
  }
  return tools;
}

function planningPatterns({ sorties = true, strikes = false } = {}) {
  const draft = { snapshotId: id, draftId: id };
  const inputs = list(record({ key: patternKey, bodyId: { ...id, maxLength: 128 } }), 0, 1);
  const variants = list(record({ path: memberPath, formation: patternKey, inputs }, ["path", "formation"]), 0, 16);
  const proposalId = { type: "string", minLength: 24, maxLength: 24, pattern: "^[0-9a-f]{24}$" };
  const withDraft = (schema, optional = false) => ({ ...schema, properties: { ...draft, ...schema.properties },
    required: ["snapshotId", ...(optional ? [] : ["draftId"]), ...schema.required] });
  const quickReview = schema => {
    const bound = withDraft(schema, true);
    bound.properties.draftHash = { ...id, description: "If supplied, require this exact revision of draftId." };
    bound.dependencies = { draftHash: ["draftId"] };
    return bound;
  };
  return {
    preview_pattern: tool("preview_pattern", patternChoice([
      ...(sorties ? [record({ ...draft, patternId, revision: patternSerial, shipId: { ...id, maxLength: 128 },
        formation: patternKey, inputs, variants }, [...Object.keys(draft), "patternId", "revision", "shipId"]),
      record({ ...draft, proposalId, forecastSlot: addressedSlot })] : []),
      ...(strikes ? [quickReview(Commands.missileStrikeRequest), quickReview(Commands.strikeSupport),
        withDraft(S.syntaxOnly(Commands.strikeRequest)), withDraft(Commands.strikeSolve)] : []),
    ]), ({ inputs, variants, ...args }) => {
      const bindings = rows => Object.fromEntries(rows.map(({ key, bodyId }) => [key, bodyId]));
      return { ...args, ...(inputs ? { inputs: bindings(inputs) } : {}), ...(variants ? {
        variants: variants.map(({ inputs, ...row }) => inputs ? { ...row, inputs: bindings(inputs) } : row),
      } : {}) };
    }),
    stage_pattern: tool("stage_pattern", patternChoice([
      ...(sorties ? [record({ ...draft, proposalId, acceptOmitted: { ...list(addressedSlot, 0, 16), uniqueItems: true } },
        [...Object.keys(draft), "proposalId"]),
      record({ ...draft, instanceId: patternSerial, action: enumeration("recall", "release") })] : []),
      ...(strikes ? [withDraft(Commands.strikeStage, true), withDraft(Commands.strikeAbort), withDraft(Commands.stageFormationRole)] : []),
      record({ ...draft, action: enumeration("unstage"),
        ...(strikes ? { hash: { type: "string", pattern: "^[0-9a-f]{64}$" } } : {}) }, [...Object.keys(draft), "action"]),
    ]), keep),
  };
}

function planningEncounters() {
  const maxShips = 256, maxTime = 86400;
  const num = { type: "number" };
  const group = record({ shipIds: ids(1, maxShips), x: num, y: num, vx: num, vy: num,
    offsetSeconds: { ...num, minimum: -maxTime, maximum: maxTime }, spacingKm: { ...num, minimum: 0 } });
  const intent = {
    ...record({ bodyId: id, contactId: id, ownerId: id, after: { ...num, minimum: .05, maximum: maxTime },
      groups: list(group, 1, maxShips), minCoast: { ...num, minimum: 0, maximum: maxTime },
      maxPeak: { ...num, minimum: 0, description: "Maximum per-hull drive brightness above idle." }, timeLocked: flag },
    ["after", "groups", "minCoast"]),
    ...choice([{ required: ["bodyId"] }, { required: ["contactId"] }]),
    not: choice([{ required: ["bodyId", "contactId"] }, { required: ["bodyId", "ownerId"] }]),
    description: "Use bodyId OR contactId (+ optional ownerId).",
  };
  return {
    preview_encounter: tool("preview_encounter", record({ snapshotId: id, draftId: id, intent }, ["snapshotId", "intent"]),
      (args, scope) => {
        const used = new Set();
        for (const [i, { shipIds }] of args.intent.groups.entries()) for (const [j, shipId] of shipIds.entries()) {
          const path = `input.intent.groups[${i}].shipIds[${j}]`;
          if (used.has(shipId)) commandError(path, "Each hull must occupy exactly one encounter slot.");
          if (used.size === maxShips) commandError(path, `Compare at most ${maxShips} hulls per encounter preview.`);
          checkHull(shipId, scope, path);
          used.add(shipId);
        }
        return args;
      }),
    stage_encounter: tool("stage_encounter", record({ snapshotId: id, optionId: patternId }), keep),
  };
}

function captainPattern() {
  const path = memberPath, cueRef = { ...id, maxLength: 128 };
  const templateKey = { ...id, maxLength: 44,
    pattern: "^(clear-cue|resume-slot|recall|set-posture:[a-z][a-z0-9_-]{0,31})$" };
  return tool("stage_link_order", patternChoice([
    record({ path, templateKey: enumeration("cue"), cueRef }),
    record({ path, templateKey }),
  ]), keep);
}

function checkHull(id, scope, path, children) {
  if (!scope?.ownHullIds) return;
  const known = scope.ownHullIds;
  if (!Commands.resolveOwnHull(known, id, { stagedIds: children }).ship)
    commandError(path, "Choose a surviving, editable own hull or a staged separation child.",
      { code: "INVALID_OWN_SHIP", alternatives: [...known, ...(children || [])].slice(0, 16),
        recovery: "Choose an own hull from situation, or stage a separate action with its childId before editing that hull." });
}

function checkChildId({ childId, shipId }, scope, path, children, changes) {
  const known = scope?.knownHullIds ?? scope?.ownHullIds;
  const side = scope?.side;
  const valid = Commands.validSeparationChildId(childId, side);
  if (valid && !known?.has(childId) && !children.has(childId)) return;
  const prefix = `${side ?? (shipId.startsWith("b-") ? "b" : "a")}-`;
  const batchIds = new Set(changes.flatMap(change => change.actions.filter(row => row.action === "separate").map(row => row.childId)));
  let n = 1, exampleChildId;
  do { exampleChildId = `${prefix}split-${n++}`; } while (known?.has(exampleChildId) || batchIds.has(exampleChildId));
  const message = valid ? "This child ID is already used by a known hull or another staged split." :
    `Child ID needs ${side ? prefix : "your side prefix (a- or b-)"} followed by 1–40 ASCII letters, digits, underscores or hyphens.`;
  commandError(path, message, { code: "CHILD_ID", exampleChildId,
    recovery: `Use a never-used ID such as ${exampleChildId} and update any references to the child in this batch, or omit childId if not addressing the child yet. The server checks ID history. Nothing changed.` });
}

const inventoriesFor = (scope, ids) => scope?.modulesFor ? ids.map(id => scope.modulesFor(id) || new Map()) : [];

function planning({ fixed = true, advanced = false, commitFields, duration, continueWindows } = {}) {
  const n = makeNormalizer(undefined, true);
  const hull = indexActions(commanderActions(n)), fleet = indexActions(fleetActions(n, fixed));
  const header = { snapshotId: id, draftId: id };
  const changes = list(choice([
    record({ hulls: ids(), actions: list(hull.union, 1, 32) }),
    record({ actions: list(fleet.union, 1, 32) }),
  ]), 1, 256);
  const decodeChanges = (args, scope) => {
    const whole = { reconfigure: [] }, own = new Map();
    const newChildren = new Set();
    for (const [i, change] of (args.changes || []).entries()) {
      const path = `input.changes[${i}]`;
      if (change.hulls) {
        for (const shipId of change.hulls) {
          const out = own.get(shipId) || newHullEdit();
          for (const [k, { action, ...value }] of change.actions.entries())
            hull.apply.get(action)(out, value, `${path}.actions[${k}]`);
          own.set(shipId, out);
        }
      } else {
        for (const [j, { action, ...value }] of change.actions.entries()) {
          const entryPath = `${path}.actions[${j}]`;
          if (value.shipId) checkHull(value.shipId, scope, `${entryPath}.shipId`, newChildren);
          if (value.targetId) checkHull(value.targetId, scope, `${entryPath}.targetId`, newChildren);
          if (action === "separate" && value.childId !== undefined) {
            checkChildId(value, scope, `${entryPath}.childId`, newChildren, args.changes);
            newChildren.add(value.childId);
          }
          fleet.apply.get(action)(whole, value, entryPath);
        }
      }
    }
    for (const [i, change] of (args.changes || []).entries()) for (const [j, id] of (change.hulls || []).entries())
      checkHull(id, scope, `input.changes[${i}].hulls[${j}]`, newChildren);
    if (whole.reset && (args.changes.length !== 1 || args.changes[0].actions.length !== 1 || args.wakeRules !== undefined))
      commandError("input.changes", "Use reset alone; it replaces the draft.");
    const { changes: _, ...binding } = args;
    const steps = [], acknowledgements = [], replaced = [];
    if (whole.reset || whole.rollout || whole.reconfigure.length)
      steps.push(whole.reconfigure.length ? whole : omit(whole, ["reconfigure"]));
    if (args.wakeRules !== undefined) steps.push({ wakeRules: args.wakeRules });
    const projected = whole.reconfigure.length && scope?.project ? scope.project(whole.reconfigure) : scope;
    for (const [shipId, out] of own) {
      if (projected !== scope) checkHull(shipId, projected, "input.changes");
      const patch = toPatch(out, out.missions.size ? inventoriesFor(projected, [shipId]) : undefined);
      if (out.captain?.proposedProgram) {
        patch.captain = out.captain.proposedProgram;
      } else if (out.captain) {
        const { briefing, ...program } = authoredProgram(out.captain.program, `${out.captain.path}.program`, inventoriesFor(projected, [shipId]));
        if (briefing !== undefined) patch.briefing = briefing;
        Object.assign(out.program, program);
      }
      if (out.ack?.continue && (Object.keys(patch).length || Object.keys(out.program).length))
        commandError("input.changes", "A hull with edits does not need an explicit continue.",
          { recovery: `Remove the continue action for ${shipId} and keep its edits. System-only edits retain standing flight and its clocks. Nothing changed.` });
      if (out.ack?.replaceStaged && (Object.keys(patch).length || Object.keys(out.program).length))
        commandError("input.changes", "Discard staged orders in a separate action before staging replacements.");
      if (Object.keys(patch).length) steps.push({ shipId, patch });
      if (out.ack) {
        const bucket = out.ack.replaceStaged ? replaced : acknowledgements;
        bucket.push([shipId, out.ack]);
      }
    }
    for (const [bucket, replaceStaged] of [[acknowledgements, false], [replaced, true]]) {
      if (!bucket.length) continue;
      const continued = bucket.filter(([, ack]) => ack.continue).map(([id]) => id);
      const held = bucket.filter(([, ack]) => ack.hold).map(([id, { hold }]) =>
        hold.purpose ? { shipIds: [id], ...hold } : id);
      steps.push({ ...(continued.length ? { continue: continued } : {}),
        ...(held.length ? { hold: held } : {}), ...(replaceStaged ? { replaceStaged } : {}) });
    }
    const programs = [...own].filter(([, v]) => Object.keys(v.program).length).map(([shipId, { program }]) =>
      ({ ships: [shipId], ...program }));
    return { ...binding, steps, programs, changes: args.changes };
  };
  const edit = !commitFields && tool(coreNames.commander, record({ ...header, changes }, ["snapshotId", "changes"]), decodeChanges, actionExample);
  const sealFields = { duration, ...(continueWindows ? { continueWindows } : {}),
    hold: n.visit(Commands.command.properties.hold), continue: ids(0), continueRest: { const: true,
      description: "Seal only (not stage:true): keep standing orders for all unaddressed hulls. For staged edits, pass continueRest:true to seal_draft." },
    replaceDraft: { const: true }, ...commitFields };
  const forbid = names => ({ properties: Object.fromEntries(names.map(name => [name, false])) });
  const commit = commitFields && tool("orders", {
    ...record({ ...header, stage: { const: true, description: "Stage for preview instead of sealing." },
      draftHash: { ...choice([id, { type: "null" }]), description: "With stage:true, require this exact base draft hash (null: no current draft)." },
      branch: { type: "string", minLength: 1, maxLength: 80, description: "With stage:true and draftId, store a named forecast alternative without changing the draft." },
      changes: { ...changes, minItems: 0, description: "Order groups. Omit or pass [] to seal without edits." },
      repairId: id, ...sealFields, ...(fixed ? { wakeRules: n.visit(Commands.command.properties.wakeRules) } : {}) }, []),
    anyOf: [
      { required: ["snapshotId", "stage"], properties: { ...forbid(["repairId", ...Object.keys(sealFields)]).properties,
        changes: { minItems: 1, type: "array" } } },
      { required: ["snapshotId"], ...forbid(["stage", "repairId", "draftId", "draftHash", "branch"]) },
      { required: ["repairId"], ...forbid(["snapshotId", "changes", "stage", "draftId", "draftHash", "branch", "wakeRules",
        ...Object.keys(sealFields).filter(key => key !== "hold" && !has(commitFields, key))]) },
    ],
  }, decodeChanges, actionExample);
  if (commit) {
    const recovery = forRegistry({ [commit.name]: commit });
    const stage = (snapshotId, shipId, draftId, action) => recovery.call(commit.name,
      { snapshotId, ...(draftId ? { draftId } : {}), stage: true, changes: [{ hulls: [shipId], actions: [action] }] });
    commit.captainControl = (snapshotId, shipId, draftId, action) => stage(snapshotId, shipId, draftId, { action, setting: true });
    commit.pruneCaptain = (snapshotId, shipId, draftId) => commit.captainControl(snapshotId, shipId, draftId, "prune-captain");
    commit.flightRecipe = (snapshotId, shipId, draftId, { kind, ...operands }) => stage(snapshotId, shipId, draftId, { action: kind, ...operands });
  }
  const open = tool(coreNames.open, record(header, ["snapshotId"]), args => args);
  const editor = () => {
    const fields = authoredProgramFields(n);
    return tool(coreNames.program,
    { type: "object", ...choice([
      record({ ...header, hulls: ids(), program: record(fields, []) }, ["snapshotId", "hulls", "program"]),
      record({ ...header, hulls: ids(), replacement: n.visit(patch.captain) }, ["snapshotId", "hulls", "replacement"]),
    ]) },
    ({ hulls, program, replacement, ...binding }, scope) => {
      for (const [i, id] of hulls.entries()) checkHull(id, scope, `input.hulls[${i}]`);
      const inventories = inventoriesFor(scope, hulls);
      if (replacement) return { ...binding, ships: hulls,
        replacement: canonicalize(replacement, "input.replacement", inventories) };
      // Authored programs project module rows to their owning hull; replacements install verbatim.
      const ownerModules = inventories.length > 1 ? [new Map(inventories.flatMap(inventory => [...inventory]))] : inventories;
      return { ...binding, ships: hulls, ...authoredProgram(program, "input.program", ownerModules) };
    });
  };
  return { ...(commit ? { orders: commit } : { [edit.name]: edit }),
    ...(advanced ? { [coreNames.program]: editor() } : { [open.name]: open }) };
}

function deployment({ patterns = false, orbitalPlacement = false } = {}) {
  const n = makeNormalizer();
  const plan = choice(Commands.deploymentFor(orbitalPlacement).oneOf.map(({ properties: { ships, ...fields }, required }) =>
    n.visit(record({ ...fields, ships: { ...ships,
      items: record(omit(ships.items.properties, patterns ? ["systems"] : ["systems", "deployFormed"]), ships.items.required) } }, required))));
  const entries = [
    action("fit", record({ plan, replace: { const: true, description: "Start a new draft rather than editing the current fit." } }, ["plan"]),
      (_, { plan, replace }) => ({ plan, ...(replace ? { reset: true } : {}) })),
    action("preset", record({ doctrineId: enumeration(...Catalogue.examples.map(row => row.id)) }), (_, value) => value),
    action("use-current", record({}), () => ({})),
    action("reset", record({}), () => ({ reset: true })),
  ];
  const by = indexActions(entries);
  const fields = { snapshotId: id, draftId: id, action: enumeration(...entries.map(e => e.name)),
    plan, replace: entries[0].schemas[0].properties.replace, doctrineId: entries[1].schemas[0].properties.doctrineId };
  // The parent checks values once. Branches select required/forbidden operands
  // without inlining the entire deployment plan for a second time.
  const options = entries.flatMap(entry => entry.schemas.map(s => ({
    properties: { action: s.properties.action, ...Object.fromEntries(["plan", "replace", "doctrineId"]
      .filter(k => !has(s.properties, k)).map(k => [k, false])) }, required: s.required,
  })));
  const schema = { ...record(fields, ["snapshotId", "action"]), anyOf: options };
  const assembly = tool(coreNames.deployment, schema, ({ action, snapshotId, draftId, ...value }) =>
    ({ snapshotId, ...(draftId === undefined ? {} : { draftId }), ...by.apply.get(action)(null, value) }));
  return { [assembly.name]: assembly };
}

function captain({ authority = {}, planning = false, compile = false, advanced = false, packet } = {}) {
  const systems = Object.keys(Commands.systems.properties).filter(kind => permits(authority, "system", kind));
  const n = makeNormalizer(authority, true);
  const entries = planning ? [] : physicalActions(n, { systems, moduleMissions: n.allowMissions, resetKinds: n.resetKinds });
  if (!planning && permits(authority, "communicate")) entries.push(
    action("message", record({ to: id, text }), (out, value) => out.messages.push(value)));
  if (!planning && permits(authority, "separate")) entries.push(action("separate", n.visit(Commands.separation),
    (out, value, path) => out.separations.push({ value, path })));
  if (!planning && permits(packet, "installedDoctrine")) entries.push(action("switch-doctrine", record({ doctrineId: id }),
    (out, { doctrineId }, path) => {
      if (!permits(packet, "installedDoctrine", doctrineId)) commandError(`${path}.doctrineId`, "Choose an installed doctrine.",
        { alternatives: packet.standingOrders.doctrines.map(row => row.id) });
      const dwell = Commands.doctrineDwellIssue(packet);
      if (dwell) commandError(`${path}.doctrineId`, dwell.message, dwell);
      out.doctrine = doctrineId;
    }));
  const out = {};
  if (entries.length) {
    entries.push(action("reset", record({}), (out, _, path) => set(out, "reset", true, path)));
    const actions = indexActions(entries);
    out[coreNames.captain] = tool(coreNames.captain, record({ changes: list(actions.union, 1, 32) }), (args, scope) => {
      const result = { ...newHullEdit(), messages: [], separations: [] };
      for (const [i, { action, ...value }] of args.changes.entries()) actions.apply.get(action)(result, value, `input.changes[${i}]`);
      if (result.reset && args.changes.length !== 1) commandError("input.changes", "Use reset alone to discard staged changes.");
      if (result.doctrine !== undefined && args.changes.length !== 1) commandError("input.changes", "Switch doctrine without other writes.");
      const inventories = inventoriesFor(scope, [scope?.shipId]);
      const orders = toPatch(result, inventories, authority);
      if (result.doctrine !== undefined) orders.doctrine = result.doctrine;
      if (result.messages.length) orders.messages = result.messages;
      if (result.separations.length) orders.separations = result.separations.map(({ value, path }) =>
        decodeSeparation(value, path, inventories, authority));
      return { ...(result.reset ? { reset: true } : {}), orders };
    }, actionExample);
  }
  if (authority.amendOrders || compile) {
    if (!advanced) out[coreNames.open] = tool(coreNames.open, record({}), args => args);
    else {
      const fields = Object.fromEntries(["watch", "responses", "doctrines", "doctrine", "doctrineDwellSeconds",
        "reviewSeconds", "reactions"].map(key => [key, canonicalProgram[key]]));
      out[coreNames.watch] = tool(coreNames.watch, record({ program: n.visit(record(fields, [])) }),
        ({ program }, scope) => {
          const decoded = canonicalize(program, "input.program", inventoriesFor(scope, [scope?.shipId]), authority);
          if (packet?.own) for (const [i, response] of (decoded.responses || []).entries()) {
            try { validateOperationalResponse(response, authority, packet.own, `input.program.responses[${i}]`); }
            catch (error) {
              if (error.code !== "CAPTAIN_PROGRAM") throw error;
              commandError(error.field, error.message, { ...(error.missingHardware ? { missingHardware: error.missingHardware } : {}) });
            }
          }
          return decoded;
        });
    }
  }
  return out;
}

module.exports = { planning, deployment, captain, coreNames, libraryPatterns, planningPatterns, planningEncounters, planningSquadrons, squadronDecision, captainPattern };
