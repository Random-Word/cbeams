(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsSquadronSchema = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const FORMAT = "cbeams.squadrons/1";
  const STANDARD_ROLES = ["lead", "spotter", "striker", "jammer", "escort", "extractor", "carrier", "screen", "interceptor"];
  const rolePattern = "^[a-z0-9][a-z0-9_-]{0,23}$";
  const leadership = ["lead", "escort", "carrier", "extractor", "spotter", "jammer", "striker"];
  const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
  const array = (items, maxItems, minItems = 0) => ({ type: "array", items, maxItems, minItems });
  const number = (minimum, maximum) => ({ type: "number", minimum, maximum });
  const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
  const choice = (...values) => ({ enum: values });
  const nullable = schema => ({ anyOf: [schema, { type: "null" }] });
  const bool = { type: "boolean" }, id = { type: "string", minLength: 1, maxLength: 128 };
  const role = { ...id, maxLength: 24, pattern: rolePattern };
  const text = { ...id, maxLength: 80 };
  const km = number(0, 10000000), seconds = number(0, 3600), tolerance = number(1, 10000);
  const velocity = number(.01, 600), angle = number(-360, 360), width = number(3, 360);
  const jsonConfig = { type: "object", maxProperties: 24,
    description: "Plain JSON object; at most 4 levels, 24 total keys and 4096 UTF-8 bytes." };
  const customParams = { name: { ...id, maxLength: 48 }, source: { ...id, maxLength: 4096, pattern: "\\S" }, config: jsonConfig };
  const stationParams = { positionTolerance: tolerance, velocityTolerance: velocity };
  const gate = object({
    type: choice("always", "target-acquired", "salvo-launched", "salvo-terminal", "threat-within-km", "under-fire",
      "relic-picked-up", "member-lost", "phase-elapsed"),
    maxSigmaKm: km, withinSeconds: seconds, radiusKm: km, seconds, minLost: integer(1, 64),
  }, ["type"]);

  const entry = (layer, ownedFields, defaultRoles, defaultPriority, description, defaults, params) =>
    ({ layer, ownedFields, defaultRoles, defaultPriority, description, defaults, params });
  const BLOCK_CATALOG = Object.fromEntries(Object.entries({
    "triangulate-array": entry("geometry", ["flight"], ["spotter"], 40, "Spread passive receivers around an objective.",
      { standoffKm: 5000, minStandoffKm: 4500, spreadDeg: 120, baseBearingDeg: null, positionTolerance: 250, velocityTolerance: 4 },
      { standoffKm: km, minStandoffKm: km, spreadDeg: width, baseBearingDeg: nullable(angle), ...stationParams }),
    "screen-formation": entry("geometry", ["flight"], ["escort", "screen", "jammer"], 45, "Screen a friendly anchor.",
      { anchorRole: "lead", frame: "threat-facing", pattern: "arc", spacingKm: 800, standoffKm: 800, angleOffsetDeg: 0, positionTolerance: 150, velocityTolerance: 3 },
      { anchorRole: role, frame: choice("threat-facing", "velocity", "body-normal", "map"), pattern: choice("arc", "line", "wedge", "flank"),
        spacingKm: km, standoffKm: km, angleOffsetDeg: angle, ...stationParams }),
    "loiter-stage": entry("geometry", ["flight"], ["striker"], 35, "Stage strike hulls cold on separated bearings.",
      { standoffKm: 5500, spreadDeg: 40, baseBearingDeg: null, positionTolerance: 300, velocityTolerance: 4 },
      { standoffKm: km, spreadDeg: width, baseBearingDeg: nullable(angle), ...stationParams }),
    "withdraw-reposition": entry("geometry", ["flight"], ["*"], 90, "Withdraw exposed hulls until the situation is quiet.",
      { scope: "member", onDamageFraction: .15, onShieldFraction: .25, onLostMembers: 0, onThreatRangeKm: 0, distanceKm: 3000, emergency: false, returnAfterQuietSeconds: 60 },
      { scope: choice("member", "squadron"), onDamageFraction: number(0, 1), onShieldFraction: number(0, 1), onLostMembers: integer(0, 64),
        onThreatRangeKm: km, distanceKm: km, emergency: bool, returnAfterQuietSeconds: seconds }),
    "passive-triangulate": entry("sensing", ["sensor"], ["spotter"], 40, "Track recent passive evidence or listen wide.",
      { trackWidthDeg: 15, wideWidthDeg: 360, staleSeconds: 15, preferNarrow: true },
      { trackWidthDeg: width, wideWidthDeg: width, staleSeconds: seconds, preferNarrow: bool }),
    "cued-terminal-ping": entry("sensing", ["sensor"], ["spotter", "lead"], 70, "Range a target for a short terminal window.",
      { withinSeconds: 15, pingSeconds: 12, trackWidthDeg: 10, activeRangeKm: 0 },
      { withinSeconds: seconds, pingSeconds: seconds, trackWidthDeg: width, activeRangeKm: km }),
    "off-axis-jam": entry("ew", ["deceiver"], ["jammer"], 60, "Jam on a selected trigger; optionally conceal when idle.",
      { trigger: "on-salvo-launch", widthDeg: 25, rangeKm: 12000, postArrivalSeconds: 5, cloakWhenIdle: false },
      { trigger: choice("on-salvo-launch", "on-threat-range", "on-incoming-fire", "always"), widthDeg: width,
        rangeKm: km, postArrivalSeconds: seconds, cloakWhenIdle: bool }),
    "ew-screen": entry("ew", ["deceiver"], ["jammer", "escort"], 58, "Cloak, displace, or project phantoms toward a spotted threat.",
      { mode: "cloak-ally", protectRole: "extractor", trigger: "always", widthDeg: 35, rangeKm: 15000,
        bearingOffsetDeg: 12, projectBands: ["drive", "laser"] },
      { mode: choice("cloak-ally", "hide-identity", "displace-ally", "project-phantom"), protectRole: role,
        trigger: choice("always", "on-threat-range", "on-incoming-fire", "on-salvo-launch"), widthDeg: width, rangeKm: km,
        bearingOffsetDeg: number(-28, 28), projectBands: {
          ...array(choice("drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"), 7, 1), uniqueItems: true } }),
    "focus-fire-cue": entry("combat", ["laser", "shield"], ["escort", "lead"], 55, "Share a fire cue and set shield posture.",
      { targetPolicy: "objective", holdFire: false, shieldMode: "auto" },
      { targetPolicy: choice("objective", "nearest", "threat-utility", "time-to-impact"), holdFire: bool,
        shieldMode: choice("auto", "steady", "cycle", "sync-open", "sync-closed") }),
    "salvo-release": entry("strike", ["flight"], ["striker"], 80, "Plot a timed volley against leader-delivered ranged evidence.",
      { maxSigmaKm: 25, maxAgeSeconds: 15, maxRangeKm: 18000, minStrikers: 1, vanguardLeadSeconds: 3, armRangeKm: 100,
        cooldownSeconds: 60, maxSalvos: 3, arriveAfterSeconds: null, coastSeconds: null },
      { maxSigmaKm: km, maxAgeSeconds: number(0, 180), maxRangeKm: km, minStrikers: integer(1, 16), vanguardLeadSeconds: seconds,
        armRangeKm: number(12, 2000), cooldownSeconds: seconds, maxSalvos: integer(1, 64),
        arriveAfterSeconds: nullable(number(.05, 3600)), coastSeconds: nullable(number(.05, 3600)) }),
    "intercept-threat": entry("combat", ["flight"], ["escort", "interceptor"], 70, "Commit a bounded screen to an approaching contact.",
      { defenseRadiusKm: 3000, releaseRadiusKm: 4500, maxCommit: 2 },
      { defenseRadiusKm: km, releaseRadiusKm: km, maxCommit: integer(1, 16) }),
    "capture-escort-cycle": entry("mission", ["flight"], ["extractor", "escort"], 65, "Extract at a public site and depart after pickup.",
      { egressPhase: "egress", escapeEscorts: true }, { egressPhase: id, escapeEscorts: bool }),
    custom: entry("custom", ["flight", "sensor", "deceiver", "laser", "shield"], ["*"], 50,
      "Run a deterministic fuel-metered JS block over leader-delivered squadron state.",
      { name: "custom", source: "", config: {} }, customParams),
  }).map(([type, value]) => [type, { type, ...value }]));

  const phase = (id, transitions = []) => ({ id, transitions });
  const transition = (to, type, fields) => ({ to, when: { type, ...fields } });
  const playbookSpecs = {
    "standoff-salvo": { summary: "Build a passive baseline, stage strikers, then release on qualified evidence.",
      md1Axes: ["target", "sensor", "ew", "posture"],
      blocks: ["triangulate-array", "loiter-stage", "passive-triangulate", "cued-terminal-ping", "off-axis-jam", "salvo-release", "withdraw-reposition"],
      phases: [phase("stage", [transition("engage", "target-acquired", { maxSigmaKm: 25 })]), phase("engage")] },
    "recon-net": { summary: "Separate passive receivers and screen the survey.",
      md1Axes: ["target", "sensor", "posture"],
      blocks: ["triangulate-array", "screen-formation", "passive-triangulate", "withdraw-reposition"], phases: [phase("survey")] },
    "escort-task-force": { summary: "Screen the extraction hull, intercept close threats and withdraw with cargo.",
      md1Axes: ["target", "posture"],
      blocks: [{ type: "screen-formation", params: { anchorRole: "extractor" } },
        "focus-fire-cue", "intercept-threat", "capture-escort-cycle", "withdraw-reposition"],
      phases: [phase("capture", [transition("egress", "relic-picked-up")]), phase("egress")] },
    "hunter-killer": { summary: "Fix and intercept delivered threats with a strike reserve.",
      md1Axes: ["target", "sensor", "posture"],
      blocks: ["passive-triangulate", "cued-terminal-ping", "focus-fire-cue", "intercept-threat", "salvo-release", "withdraw-reposition"],
      phases: [phase("hunt", [transition("engage", "target-acquired")]), phase("engage")] },
  };
  const PLAYBOOKS = Object.fromEntries(Object.entries(playbookSpecs).map(([id, book]) => [id, {
    ...book, blocks: book.blocks.map(block => normalizeBlock(typeof block === "string" ? { type: block } : block)),
  }]));
  const blockFields = { id, priority: integer(0, 100), roles: array({ anyOf: [role, { const: "*" }] }, 16, 1),
    when: gate, phase: id, phases: array(id, 16, 1), enabled: bool };
  const blocksSchema = (patch = false) => ({ oneOf: Object.values(BLOCK_CATALOG).map(({ type, params }) => {
    const sourceRequired = type === "custom" && !patch;
    return object({ type: { const: type }, ...blockFields, params: object(params, sourceRequired ? ["source"] : []) },
      sourceRequired ? ["type", "params"] : ["type"]);
  }) });
  const blockSchema = blocksSchema(), blockPatchSchema = blocksSchema(true);
  const phases = array(object({ id, blocks: array(id, 24), transitions: array(object({ to: id, when: gate }, ["to", "when"]), 16) }, ["id"]), 16, 1);
  const layer = integer(0, 2), coordinate = number(-10000000, 10000000);
  const objective = { oneOf: [
    object({ kind: { const: "body" }, bodyId: id }, ["kind", "bodyId"]),
    object({ kind: { const: "friendly" }, shipId: id }, ["kind", "shipId"]),
    object({ kind: { const: "contact" }, contactId: id }, ["kind", "contactId"]),
    object({ kind: { const: "point" }, x: coordinate, y: coordinate, layer }, ["kind", "x", "y"]),
  ] };
  const fields = {
    id, name: text, leaderId: id, members: array({ anyOf: [id, object({ shipId: id, role }, ["shipId"])] }, 64, 1),
    objective: nullable(objective), playbook: nullable(choice(...Object.keys(PLAYBOOKS))),
    blocks: array(blockSchema, 24), phases, activePhase: id, reviewSeconds: number(.5, 600), enabled: bool,
    escalation: nullable({ anyOf: [choice("deterministic", "captain", "hold"), object({ enabled: bool })] }), reassign: bool,
    overrides: object(Object.fromEntries(Object.values(BLOCK_CATALOG).filter(({ type }) => type !== "custom").map(({ type, params }) =>
      [type, object({ ...blockFields, params: object(params) })]))),
    extraBlocks: array(blockSchema, 24),
  };
  const MUTATION_SCHEMA = { oneOf: ["kind", "op"].flatMap(key => [
    object({ [key]: { const: "upsert" }, ...fields, createId: id, squadron: object(fields) }, [key]),
    object({ [key]: { const: "remove" }, id }, [key, "id"]),
    object({ [key]: { const: "set-phase" }, id, phase: id }, [key, "id", "phase"]),
  ]) };
  const escalationDecision = object({ setPhase: id, setObjective: nullable(objective),
    patchBlocks: array(blockPatchSchema, 24, 1), enabled: bool });

  const plainObject = value => value !== null && typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
  const unsafeKey = key => ["__proto__", "constructor", "prototype"].includes(key);
  function quotedBytes(text) {
    let bytes = 2;
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i);
      if (code > 0xffff) { bytes += 4; i++; }
      else if (code >= 0xd800 && code <= 0xdfff) bytes += 6;
      else if (code < 32) bytes += code >= 8 && code <= 10 || code === 12 || code === 13 ? 2 : 6;
      else if (code === 34 || code === 92) bytes += 2;
      else bytes += code < 128 ? 1 : code < 2048 ? 2 : 3;
    }
    return bytes;
  }
  function boundedJSON(value, path, maxKeys = 24, maxBytes = 4096) {
    let remaining = maxKeys, bytes = 0;
    function charge(count) {
      bytes += count;
      if (bytes > maxBytes) invalid(path, `JSON object exceeds ${maxBytes} UTF-8 bytes.`);
    }
    function walk(node, depth, at) {
      if (node === null || typeof node === "boolean" || Number.isFinite(node)) return charge(String(node).length);
      if (typeof node === "string") {
        charge(node.length > maxBytes ? node.length : quotedBytes(node));
        return;
      }
      if (depth >= 4) invalid(at, "JSON object or array exceeds four levels.");
      if (Array.isArray(node) && node.length <= 24) {
        charge(2 + Math.max(0, node.length - 1));
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1, `${at}[${i}]`);
        return;
      }
      if (!plainObject(node)) invalid(at, "Use finite plain JSON values and arrays of at most 24 items.");
      charge(2);
      let first = true;
      for (const [k, child] of Object.entries(node)) {
        if (unsafeKey(k) || k.length > maxBytes || --remaining < 0)
          invalid(at, `Use at most ${maxKeys} safe JSON keys.`);
        charge(quotedBytes(k) + (first ? 1 : 2));
        first = false;
        walk(child, depth + 1, `${at}.${k}`);
      }
    }
    if (!plainObject(value)) invalid(path, "Use a plain JSON object.");
    walk(value, 0, path);
    return value;
  }

  function copy(value) {
    return Array.isArray(value) ? value.map(copy) : value && typeof value === "object" ?
      Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) : value;
  }
  function check(value, schema, path) {
    if (schema === jsonConfig) return boundedJSON(value, path);
    const variants = schema.oneOf || schema.anyOf;
    if (variants) {
      const variant = variants.find(s => Object.entries(s.properties || {}).some(([k, v]) =>
        Object.hasOwn(v, "const") && value != null && value[k] === v.const));
      if (variant) return check(value, variant, path);
      for (const option of variants) {
        try { check(value, option, path); return; } catch (error) { if (!error.path) throw error; }
      }
    } else {
      const { type, minimum, maximum, minItems, maxItems, minLength, maxLength, pattern } = schema;
      if (type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
        for (const k of schema.required) if (!Object.hasOwn(value, k))
          invalid(`${path}.${k}${k === "params" && value.type === "custom" ? ".source" : ""}`, "Required field missing.");
        for (const [k, v] of Object.entries(value)) {
          if (!Object.hasOwn(schema.properties, k)) invalid(`${path}.${k}`, "Unknown field.");
          check(v, schema.properties[k], `${path}.${k}`);
        }
        return;
      }
      if (type === "array" && Array.isArray(value) && value.length >= minItems && value.length <= maxItems) {
        if (schema.uniqueItems && new Set(value).size !== value.length) invalid(path, "Use distinct entries.");
        value.forEach((v, i) => check(v, schema.items, `${path}[${i}]`)); return;
      }
      if ((type === "number" || type === "integer") && (type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
          value >= minimum && value <= maximum) return;
      if (type === "string" && typeof value === "string" && value.length >= minLength && value.length <= maxLength &&
          (!pattern || new RegExp(pattern).test(value)) &&
          (schema !== id || !["__proto__", "constructor", "prototype"].includes(value))) return;
      if (type === "boolean" && typeof value === "boolean" || type === "null" && value === null ||
          schema.enum?.includes(value) || Object.hasOwn(schema, "const") && value === schema.const) return;
    }
    invalid(path, "Value does not match the squadron schema.");
  }
  function invalid(path, message) { throw Object.assign(new Error(message), { path }); }

  function chooseLeader(members) {
    for (const preferred of leadership) {
      const member = members.find(row => row.role === preferred);
      if (member) return member.shipId;
    }
    return members[0]?.shipId ?? null;
  }
  function inferRoles(ships, _playbook) {
    const members = ships.filter(s => s.alive !== false).map(s => {
      const has = type => s.inventory?.some(m => m.type === type && m.hp > 0) ??
        s.modules?.[type] > 0;
      return { shipId: s.id, role: has("warhead") ? "striker" : has("capture") ? "extractor" :
        has("laser") ? "escort" : has("deceiver") ? "jammer" : has("sensor") ? "spotter" : "screen" };
    });
    return { members, leaderId: chooseLeader(members) };
  }
  function normalizeBlock(block) {
    const { type } = block, catalog = BLOCK_CATALOG[type];
    return { type, priority: catalog.defaultPriority, roles: [...catalog.defaultRoles], when: { type: "always" }, enabled: true,
      ...copy(block), params: { ...copy(catalog.defaults), ...copy(block.params) } };
  }
  function patchBlocks(blocks, patches, { existingOnly = false } = {}) {
    const next = [...blocks];
    for (const [i, patch] of patches.entries()) {
      check(patch, blockPatchSchema, `blocks[${i}]`);
      const matches = next.flatMap((block, index) =>
        (patch.id ? block.id === patch.id : block.type === patch.type) ? [index] : []);
      if (matches.length > 1 || (existingOnly && !matches.length))
        invalid(`blocks[${i}]`, "Choose one existing block by ID or unique type.");
      const index = matches[0] ?? next.length, block = next[index];
      if (block && block.type !== patch.type) invalid(`blocks[${i}].type`, "A block ID cannot change type.");
      next[index] = { ...block, ...patch, params: { ...block?.params, ...patch.params } };
      check(next[index], blockSchema, `blocks[${i}]`);
    }
    return next;
  }
  function expandPlaybook(playbookId, overrides = {}, extraBlocks = []) {
    if (!Object.hasOwn(PLAYBOOKS, playbookId)) invalid("playbook", "Unknown squadron playbook.");
    check(overrides, fields.overrides, "overrides");
    check(extraBlocks, fields.extraBlocks, "extraBlocks");
    const { summary, blocks, phases } = PLAYBOOKS[playbookId];
    return { summary, phases: copy(phases), blocks: [
      ...blocks.map(block => normalizeBlock({ ...block, ...overrides[block.type],
        params: { ...block.params, ...overrides[block.type]?.params } })), ...extraBlocks.map(normalizeBlock),
    ] };
  }
  function normalizeSquadron(input, { ships = [], previous } = {}) {
    check(input, object(fields), "squadron");
    const { members: supplied, overrides, extraBlocks, reassign: _reassign, ...rest } = input;
    const playbook = input.playbook !== undefined ? input.playbook : previous?.playbook ?? null;
    const expand = playbook && (!previous || playbook !== previous.playbook || overrides || extraBlocks) ?
      expandPlaybook(playbook, overrides, extraBlocks) : null;
    const inferred = new Map(inferRoles(ships, playbook).members.map(m => [m.shipId, m.role]));
    const members = (supplied ?? previous?.members ?? []).map(row => {
      const shipId = typeof row === "string" ? row : row.shipId;
      return { shipId, role: row.role ?? inferred.get(shipId) ?? "screen" };
    });
    if (!members.length || new Set(members.map(m => m.shipId)).size !== members.length)
      invalid("squadron.members", "Choose distinct own hulls for the squadron.");
    const leaderId = input.leaderId ?? (members.some(m => m.shipId === previous?.leaderId) ? previous.leaderId : chooseLeader(members));
    if (!members.some(m => m.shipId === leaderId)) invalid("squadron.leaderId", "The leader must be a member.");
    const blocks = input.blocks?.map(normalizeBlock) ?? expand?.blocks ??
      (input.playbook === null && previous?.playbook ? [] : [...(previous?.blocks ?? []), ...(extraBlocks || []).map(normalizeBlock)]);
    if (blocks.length > 24) invalid("squadron.blocks", "Choose at most 24 blocks.");
    const blockIds = blocks.map(b => b.id).filter(Boolean);
    if (new Set(blockIds).size !== blockIds.length) invalid("squadron.blocks", "Block IDs must be distinct.");
    const phaseRows = copy(input.phases ?? expand?.phases ?? previous?.phases ?? [phase("main")]);
    for (const block of blocks) if (block.type === "capture-escort-cycle" &&
        !phaseRows.some(row => row.id === block.params.egressPhase)) phaseRows.push(phase(block.params.egressPhase));
    if (phaseRows.length > 16) invalid("squadron.phases", "Choose at most 16 phases including capture egress phases.");
    const phaseIds = new Set(phaseRows.map(row => row.id));
    if (phaseIds.size !== phaseRows.length) invalid("squadron.phases", "Phase IDs must be distinct.");
    for (const [i, row] of phaseRows.entries()) {
      if (row.transitions?.some(t => !phaseIds.has(t.to))) invalid(`squadron.phases[${i}].transitions`, "Transition destination must be a defined phase.");
      if (row.blocks?.some(ref => !blocks.some(b => ref === b.id || ref === b.type)))
        invalid(`squadron.phases[${i}].blocks`, "Phase references an unknown block.");
    }
    for (const [i, block] of blocks.entries()) {
      if ([...(block.phases || []), ...(block.phase ? [block.phase] : [])].some(ref => !phaseIds.has(ref)))
        invalid(`squadron.blocks[${i}]`, "Block references an unknown phase.");
      if (block.type === "salvo-release" && block.params.arriveAfterSeconds != null && block.params.coastSeconds != null)
        invalid(`squadron.blocks[${i}].params`, "Choose an arrival or a coast clock, not both.");
    }
    const activePhase = input.activePhase ?? (phaseIds.has(previous?.activePhase) ? previous.activePhase : phaseRows[0].id);
    if (!phaseIds.has(activePhase)) invalid("squadron.activePhase", "Choose a defined phase.");
    return { name: previous?.name ?? "Squadron", reviewSeconds: previous?.reviewSeconds ?? 5, enabled: previous?.enabled ?? true,
      objective: previous?.objective ?? null,
      escalation: previous ? previous.escalation : blocks.some(block => block.enabled) ? "captain" : null, ...copy(rest),
      leaderId, members, playbook, blocks, phases: phaseRows, activePhase };
  }
  function validateMutation(mutation) {
    check(mutation, MUTATION_SCHEMA, "mutation");
    const { kind, op, squadron, ...fields } = mutation;
    if (squadron && Object.keys(fields).some(k => !["reassign", "id", "createId"].includes(k)))
      invalid("mutation.squadron", "Use either nested or inline squadron fields.");
    if (squadron?.id && fields.id && squadron.id !== fields.id) invalid("mutation.id", "Squadron IDs disagree.");
    return { kind: kind ?? op, ...fields, ...squadron };
  }
  function validateEscalation(decision) {
    if (decision && Object.keys(decision).length === 1 && decision.kind === "continue") return {};
    check(decision, escalationDecision, "decision");
    return copy(decision);
  }
  return { FORMAT, STANDARD_ROLES, BLOCK_CATALOG, PLAYBOOKS, MUTATION_SCHEMA, inferRoles, expandPlaybook,
    normalizeSquadron, validateMutation, validateEscalation, chooseLeader, patchBlocks, copy, boundedJSON, plainObject,
    blockSchema, blockPatchSchema };
});
