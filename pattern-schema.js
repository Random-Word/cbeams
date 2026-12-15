(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./module-physics.js") : root.ModulePhysics);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PatternSchema = api;
})(globalThis, function (Physics) {
  "use strict";
  const FORMAT = "cbeams.pattern/1", MAX_BYTES = 64 * 1024, KIT_MODULE_LIMIT = 64;
  const KINDS = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"];
  const SYSTEMS = ["sensor", "laser", "shield", "deceiver"];
  const LINK_VERBS = ["set-posture", "cue", "clear-cue", "resume-slot", "recall"];
  const def = name => ({ $ref: `#/$defs/${name}` });
  const record = (properties, required = Object.keys(properties)) =>
    ({ type: "object", properties, required, additionalProperties: false });
  const en = (...values) => ({ enum: values });
  const union = (...anyOf) => ({ anyOf });
  const tag = (kind, fields = {}, field = "kind") => record({ [field]: en(kind), ...fields });
  const list = (items, maxItems, minItems = 0, uniqueItems = false) =>
    ({ type: "array", items, minItems, maxItems, ...(uniqueItems ? { uniqueItems } : {}) });
  const num = (minimum, maximum, type = "number") => ({ type, minimum, maximum });
  const int = (min, max) => num(min, max, "integer");
  const positive = maximum => ({ type: "number", exclusiveMinimum: 0, maximum });
  const text = maxLength => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
  const bool = { type: "boolean" }, key = def("Key"), label = def("Label");
  const time = num(5, 86400), dwell = num(5, 600), km = num(-100000, 100000);
  const angle = num(-Math.PI, Math.PI), width = num(.05, Physics.MAX_ARC_INPUT);
  const band = en(...KINDS, "quantum-endpoint");
  const fixed = tag("fixed", { angleRad: angle });
  const baseAim = union(fixed, tag("auto"), tag("off"));
  const shieldAim = union(fixed, tag("outward"), tag("cue"));
  const aim = union(...baseAim.anyOf, tag("outward"), tag("cue"));
  const baseOnly = allowed => ({ ...allowed,
    description: "Use one of these base aim settings. For outward or cue aim, put the write in a row listed by a named doctrine." });
  const beamWrite = (system, fields) => record({ system: en(system), ...fields }, ["system"]);
  const qualification = { enterMarginKm: num(0, 100000), exitMarginKm: num(0, 100000),
    maxAgeSeconds: num(0, 600), maxSigmaKm: positive(100000), trigger: en("within", "crossing") };
  const bands = { band, minConfidence: positive(1) };
  const defs = {
    Key: { type: "string", minLength: 1, maxLength: 32, pattern: "^[a-z][a-z0-9_-]*(?![\\s\\S])" },
    Label: text(60),
    Bundle: record({ format: en(FORMAT), title: label, root: key, roles: list(def("Role"), 32, 1),
      nodes: list(def("Node"), 16, 1) }),
    Role: record({ key, label, kit: list(record({ kind: en(...KINDS), count: int(1, KIT_MODULE_LIMIT) }), KINDS.length, 1),
      program: def("ProgramRecipe"), authoring: record({
        intent: { type: "string", maxLength: 4000 }, allowedWrites: list({ type: "string", maxLength: 64 }, 32, 0, true),
        structured: { type: "string", maxLength: 16000 },
      }, ["intent", "allowedWrites"]) }, ["key", "label", "kit", "program"]),
    Node: record({ key, label, leadRole: key, members: list(def("Member"), 16), formations: list(def("Formation"), 8, 1),
      defaultFormation: key, choose: list(def("VariantRule"), 8), recall: def("RecallPolicy"),
      coordinator: list(def("CoordinatorRow"), 8) }, ["key", "leadRole", "members", "formations", "defaultFormation", "choose", "recall"]),
    Member: record({ key, label, part: union(tag("role", { role: key }), tag("node", { node: key })), required: bool,
      link: record({ verbs: list(en(...LINK_VERBS), LINK_VERBS.length, 0, true) }) }, ["key", "part", "required", "link"]),
    Formation: record({ key, label, frame: def("Frame"), slots: list(record({ member: key, forwardKm: km, lateralKm: km }), 16),
      zone: union(tag("disc", { radiusKm: positive(100000) }),
        tag("box", { halfForwardKm: positive(100000), halfLateralKm: positive(100000) })),
      approach: record({ timeoutSeconds: time, positionToleranceKm: num(1, 10000), velocityToleranceKmS: num(.01, 600) }) }),
    Frame: union(tag("leadVelocity"), tag("bodyNormal", { bodyInput: key }), tag("contactBearing", { contactInput: key }),
      tag("map", { angleRad: angle })),
    VariantRule: record({ when: tag("lowOrbit", { bodyInput: key, enterAltitudeKm: positive(100000), exitAltitudeKm: positive(100000) }),
      formation: key, dwellSeconds: dwell }),
    RecallPolicy: record({ beforeLeadFlight: en("recall", "independent"), timeoutSeconds: time }),
    ProgramRecipe: record({ systems: list(def("BaseWrite"), 4), rows: list(def("PolicyRow"), 16),
      doctrines: list(def("NamedDoctrine"), 16, 1), doctrine: key, responses: list(key, 16, 0, true),
      reviewSeconds: num(.5, 600), doctrineDwellSeconds: dwell }, []),
    NamedDoctrine: record({ key, rows: list(key, 16, 1, true), fuel: int(50, 10000) }, ["key", "rows"]),
    PolicyRow: record({ key, when: def("Condition"), subject: def("Subject"), writes: list(def("Write"), 8, 1),
      overrides: list(key, 15, 1, true) }, ["key", "when", "subject", "writes"]),
    Subject: union(tag("self"), tag("hardware", { system: en(...SYSTEMS) }), tag("role", { role: key })),
    Condition: union(tag("default"), tag("assignedBoundaryCue", qualification), tag("assignedBandCue", { ...qualification, ...bands }),
      tag("lostHardware", { moduleKind: en(...KINDS) }), tag("damage", { minHpLoss: positive(100000) }),
      tag("flightFailed"), tag("incomingBeams")),
    Schedule: record({ period: num(1, 120), duty: num(0, 1), phase: num(0, 120) }),
    Write: union(
      beamWrite("sensor", { aim, width, active: bool, policy: en("coverage", "precision", "pursuit"), focusWidth: width,
        schedule: def("Schedule") }),
      beamWrite("laser", { aim: union(fixed, tag("auto"), tag("outward"), tag("cue")), enabled: bool, width,
        maxEvidenceAge: num(0, 86400), schedule: def("Schedule") }),
      beamWrite("deceiver", { aim: shieldAim, width, effect: en("none", "conceal", "jam"),
        allocation: en("manual", "cloak-vessel", "hide-identity"),
        concealBands: list(en(...KINDS), 7, 0, true), projectBands: list(en(...KINDS), 7, 0, true), schedule: def("Schedule") }),
      beamWrite("shield", { aim: shieldAim, width, enabled: bool, strategy: en("steady", "cycle"), schedule: def("Schedule") }),
      tag("flight", { template: union(tag("coast"), tag("burn", { headingRad: angle, power: positive(1), seconds: num(.05, 600) })) }, "system")),
    CoordinatorRow: record({ key, when: union(tag("boundary", qualification), tag("bandBoundary", { ...qualification, ...bands })),
      contact: en("commanderPriority"), zone: en("thisFormation"),
      members: union(tag("explicit", { keys: list(key, 16, 1, true) }),
        tag("nearest", { keys: list(key, 16, 1, true), count: int(1, 16) })),
      dispatch: union(...LINK_VERBS.map(verb => tag(verb, verb === "set-posture" ? { doctrine: key } : {}, "verb"))),
      dwellSeconds: dwell, cueLifetimeSeconds: time, overrides: list(key, 7, 1, true) },
    ["key", "when", "contact", "zone", "members", "dispatch", "dwellSeconds", "cueLifetimeSeconds"]),
  };
  defs.BaseWrite = union(...defs.Write.anyOf.slice(0, 4).map(rule => {
    const { system, ...settings } = rule.properties;
    const kind = system.enum[0];
    return beamWrite(kind, { ...settings, aim: baseOnly(kind === "sensor" ? baseAim :
      union(fixed, ...(kind === "laser" ? [tag("auto")] : []))) });
  }));
  const launchable = bundle => !!bundle?.nodes.find(node => node.key === bundle.root)?.formations.some(f => f.slots.length);
  function schema(name) {
    const needed = {};
    function visit(rule) {
      if (rule.$ref) {
        const key = rule.$ref.slice(8);
        if (!Object.hasOwn(needed, key)) {
          needed[key] = defs[key];
          visit(defs[key]);
        }
      } else if (rule.properties) Object.values(rule.properties).forEach(visit);
      else if (rule.items) visit(rule.items);
      else if (rule.anyOf) rule.anyOf.forEach(visit);
    }
    visit(def(name));
    return { $schema: "https://json-schema.org/draft/2020-12/schema", ...def(name), $defs: needed };
  }
  function freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.freeze(value);
      Object.values(value).forEach(freeze);
    }
    return value;
  }
  const jsonSchema = freeze(schema("Bundle"));
  const programSchema = freeze(schema("ProgramRecipe"));
  const WRITE_FIELDS = freeze([...defs.Write.anyOf.flatMap(({ properties: { system, ...settings } }) =>
    system.enum[0] === "flight" ? ["flight"] : Object.keys(settings).map(field => `${system.enum[0]}.${field}`)),
    "deceiver.signalTargetId"]);
  function issue(path, actual, bound, repair, code = "PATTERN_INVALID", status = 400) {
    return Object.assign(new Error(`${path}: ${repair}`), { code, status,
      issues: [{ path, actual: actual ?? null, bound, repair }] });
  }
  const summary = v => Array.isArray(v) ? `${v.length} entries` : typeof v === "object" && v !== null ?
    "object" : typeof v === "string" && v.length > 80 ? `${v.slice(0, 77)}...` : v ?? null;
  function check(rule, value, path) {
    if (rule.$ref) return check(defs[rule.$ref.slice(8)], value, path);
    if (rule.anyOf) {
      const field = Object.keys(rule.anyOf[0].properties)[0];
      const options = rule.anyOf.map(branch => branch.properties[field].enum[0]);
      const index = options.indexOf(value?.[field]);
      if (index < 0) throw issue(`${path}.${field}`, summary(value?.[field]), options,
        rule.description || "Select a supported alternative.");
      return check(rule.anyOf[index], value, path);
    }
    if (rule.enum) {
      if (!rule.enum.includes(value)) throw issue(path, summary(value), rule.enum, "Select a supported value.");
      return;
    }
    if (rule.type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          ![null, Object.prototype].includes(Object.getPrototypeOf(value)))
        throw issue(path, summary(value), "object", "Supply a JSON record.");
      for (const field of Object.keys(value)) if (!Object.hasOwn(rule.properties, field))
        throw issue(`${path}.${String(summary(field))}`, summary(value[field]), Object.keys(rule.properties), "Remove the unknown field.");
      for (const field of rule.required) if (!Object.hasOwn(value, field))
        throw issue(`${path}.${field}`, null, "required", "Supply this field.");
      for (const [field, v] of Object.entries(value)) check(rule.properties[field], v, `${path}.${field}`);
    } else if (rule.type === "array") {
      if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems)
        throw issue(path, Array.isArray(value) ? value.length : summary(value), [rule.minItems, rule.maxItems], "Use a bounded list.");
      for (let i = 0; i < value.length; i++) check(rule.items, value[i], `${path}[${i}]`);
      if (rule.uniqueItems && new Set(value).size !== value.length)
        throw issue(path, value.length - new Set(value).size, 0, "Remove duplicate entries.");
    } else if (rule.type === "string") {
      const length = typeof value === "string" ? [...value].length : 0;
      if (typeof value !== "string" || length < rule.minLength || length > rule.maxLength ||
          !new RegExp(rule.pattern, "u").test(value))
        throw issue(path, summary(value), { minLength: rule.minLength, maxLength: rule.maxLength, pattern: rule.pattern },
          "Use bounded text matching this field's format.");
    } else if (rule.type === "boolean") {
      if (typeof value !== "boolean") throw issue(path, summary(value), "boolean", "Use true or false.");
    } else if (!Number.isFinite(value) || (rule.type === "integer" && !Number.isInteger(value)) ||
        value < rule.minimum || value <= rule.exclusiveMinimum || value > rule.maximum) {
      throw issue(path, summary(value), { type: rule.type, min: rule.minimum, above: rule.exclusiveMinimum, max: rule.maximum },
        "Use a finite number within the bounds.");
    }
  }
  const get = (map, name, path) => {
    if (!map.has(name)) throw issue(path, name, [...map.keys()], "Reference a declared key.");
    return map.get(name);
  };
  function index(values, field, path) {
    const map = new Map();
    values.forEach((v, i) => {
      if (map.has(v[field])) throw issue(`${path}[${i}].${field}`, v[field], "unique", "Use a distinct key.");
      map.set(v[field], v);
    });
    return map;
  }
  function checkQualification(when, path) {
    if (when.exitMarginKm !== undefined && when.exitMarginKm <= when.enterMarginKm)
      throw issue(`${path}.exitMarginKm`, when.exitMarginKm, { above: when.enterMarginKm }, "Release beyond the entry margin.");
    if (when.trigger === "crossing" && when.maxAgeSeconds === 0)
      throw issue(`${path}.maxAgeSeconds`, 0, { above: 0 }, "A crossing needs two distinct fresh measurement epochs.");
  }
  const implicitGrants = {
    "deceiver.concealBands": "deceiver.effect",
    "deceiver.projectBands": "deceiver.effect",
    "sensor.focusWidth": "sensor.width",
  };
  function effectiveWrite({ system, aim, template, ...settings }) {
    if (system === "flight") return { system, fields: [{ key: "flight", permission: "flight", value:
      template.kind === "coast" ? { mode: "coast" } :
        { mode: "burn", heading: template.headingRad, power: template.power, duration: template.seconds } }] };
    settings = Physics.normalizeArcSettings(settings);
    const fields = [];
    const put = (key, value, permission = key, behavior = "set", implicit = false) => {
      const impliedBy = implicit ? implicitGrants[`${system}.${key}`] : undefined;
      fields.push({ key, value, permission: `${system}.${permission}`, behavior,
        ...(impliedBy ? { impliedBy } : {}) });
    };
    if (system === "deceiver" && Object.hasOwn(settings, "effect")) {
      for (const key of ["concealBands", "projectBands"]) if (!Object.hasOwn(settings, key))
        put(key, null, key, settings.effect === "conceal" ? "set" : "native-band-reset", true);
      if (settings.effect === "conceal") put("signalTargetId", "self");
    }
    if (aim) {
      const { kind } = aim;
      put("mode", kind === "outward" ? "fixed" : kind === "cue" ? "track" : kind, "aim");
      put("targetId", null, "aim", kind === "cue" ? "cue" : "set");
      if (kind === "outward") put("heading", null, "aim", "outward");
      if (kind === "fixed") put("heading", aim.angleRad, "aim");
      if (system === "laser") put("targetIds", null, "aim", "native-priority-reset");
    }
    for (const [field, value] of Object.entries(settings)) put(field, value);
    if (system === "sensor" && Object.hasOwn(settings, "width") && !Object.hasOwn(settings, "focusWidth"))
      put("focusWidth", settings.width, "focusWidth", "native-clamp", true);
    return { system, fields, gate: aim?.kind === "outward" || aim?.kind === "cue" ? aim.kind : null };
  }
  const fields = w => [...new Set(effectiveWrite(w).fields.map(f => f.permission))];
  function writerConflicts(entries) {
    const byField = new Map(), earlier = new Set();
    for (const { key: name, writes, overrides = [], path } of entries) {
      const claims = new Set(), replaced = new Set();
      for (const field of writes) {
        const previous = byField.get(field);
        if (claims.has(field) || previous && !overrides.includes(previous))
          throw issue(path, field, previous ? { overrides: previous } : "one writer per field",
            "Remove the overlapping write or explicitly override its earlier row.");
        if (previous) replaced.add(previous);
        claims.add(field); byField.set(field, name);
      }
      for (const other of overrides) if (!earlier.has(other) || !replaced.has(other))
        throw issue(`${path}.overrides`, other, [...replaced], "Reference an earlier row whose field this row replaces.");
      earlier.add(name);
    }
  }
  function programSemantics(p, role, path) {
    const hardware = new Set(role.kit.map(k => k.kind));
    if (p.reviewSeconds !== undefined && Math.abs(p.reviewSeconds * 20 - Math.round(p.reviewSeconds * 20)) > 1e-7)
      throw issue(`${path}.reviewSeconds`, p.reviewSeconds, ".5–600 s in .05 s steps", "Use a review period on the integration grid.");
    const rows = index(p.rows || [], "key", `${path}.rows`), admitted = new Set();
    const doctrines = index(p.doctrines || [], "key", `${path}.doctrines`);
    const responseKeys = new Set(p.responses || []);
    const checkWrite = (w, at, fixedOnly) => {
      const kind = w.system === "flight" ? w.template.kind === "burn" && "drive" : w.system;
      if (kind && !hardware.has(kind)) throw issue(at, kind, [...hardware], "Fit the required hardware or remove this write.");
      if (!fields(w).length) throw issue(at, 0, { min: 1 }, "Name at least one setting to write.");
      if (fixedOnly && ["cue", "outward"].includes(w.aim?.kind))
        throw issue(`${at}.aim.kind`, w.aim.kind, "static aim", "Move dynamic aim into a named doctrine.");
      if (w.schedule && w.schedule.phase >= w.schedule.period)
        throw issue(`${at}.schedule.phase`, w.schedule.phase, { below: w.schedule.period }, "Use a phase within this period.");
      if (Physics.normalizeArcWidth(w.focusWidth) > Physics.normalizeArcWidth(w.width))
        throw issue(`${at}.focusWidth`, w.focusWidth, { max: w.width }, "Keep the focus arc inside the planned sensor arc.");
      if (w.system === "shield" && ((w.strategy === "cycle") !== !!w.schedule))
        throw issue(at, w.strategy, "cycle and schedule together", "Supply both cycle and its schedule, or omit both.");
      if (w.system === "deceiver" && w.allocation !== undefined &&
          (w.effect !== "conceal" || w.allocation !== "manual" && (w.concealBands || w.projectBands)))
        throw issue(`${at}.allocation`, w.allocation, "v21 conceal; automatic presets omit both manual lists",
          "Set effect:'conceal' and remove the manual lists for an automatic preset, or select manual.");
      if (w.system === "deceiver" && (w.concealBands || w.projectBands)) {
        const count = (w.concealBands?.length ?? 0) + (w.projectBands?.length ?? 0);
        if (w.effect !== "conceal" || !w.concealBands || !w.projectBands || count < 1 || count > 7 ||
            w.concealBands.some(kind => w.projectBands.includes(kind)))
          throw issue(at, { effect: w.effect ?? null, count }, "conceal with 1–7 distinct bands across both lists",
            "Set effect:'conceal' and choose both lists without concealing and projecting the same band.");
      }
    };
    (p.systems || []).forEach((w, i) => checkWrite(w, `${path}.systems[${i}]`, false));
    index(p.systems || [], "system", `${path}.systems`);
    const placements = new Map();
    (p.rows || []).forEach((row, i) => {
      const at = `${path}.rows[${i}]`;
      placements.set(row.key, at);
      checkQualification(row.when, `${at}.when`);
      if (row.subject.kind === "role" && row.subject.role !== role.key)
        throw issue(`${at}.subject.role`, row.subject.role, role.key, "A local policy can only write its own bound role.");
      if (row.when.kind === "lostHardware" && !hardware.has(row.when.moduleKind))
        throw issue(`${at}.when.moduleKind`, row.when.moduleKind, [...hardware], "Check for loss only of fitted hardware.");
      row.writes.forEach((w, j) => {
        const place = `${at}.writes[${j}]`;
        checkWrite(w, place, responseKeys.has(row.key));
        if (row.subject.kind === "hardware" && w.system !== row.subject.system)
          throw issue(place, w.system, row.subject.system, "Write only the selected hardware kind.");
        if (w.aim?.kind === "cue" && !["assignedBoundaryCue", "assignedBandCue"].includes(row.when.kind))
          throw issue(`${place}.aim.kind`, "cue", "assignedCue condition", "Gate cue pointing on qualified delivered evidence.");
      });
    });
    const selected = (ids, at) => ids.map((id, i) => {
      admitted.add(id);
      return get(rows, id, `${at}[${i}]`);
    });
    const writers = row => ({ ...row, path: `${placements.get(row.key)}.writes`, writes: row.writes.flatMap(fields) });
    if (doctrines.size || p.doctrine !== undefined || p.doctrineDwellSeconds !== undefined)
      get(doctrines, p.doctrine, `${path}.doctrine`);
    const doctrineFields = new Set();
    (p.doctrines || []).forEach((d, i) => {
      const on = selected(d.rows, `${path}.doctrines[${i}].rows`);
      const entries = on.map(row => {
        if (responseKeys.has(row.key) || ["damage", "flightFailed", "incomingBeams"].includes(row.when.kind))
          throw issue(placements.get(row.key), row.when.kind, "local doctrine condition", "Use this event only as a prepared response.");
        const entry = writers(row);
        entry.writes.forEach(field => doctrineFields.add(field));
        return entry;
      });
      writerConflicts(entries);
    });
    writerConflicts(selected(p.responses || [], `${path}.responses`).map(row => {
      const entry = writers(row);
      if (!["damage", "flightFailed", "incomingBeams"].includes(row.when.kind) || row.overrides ||
          entry.writes.some(field => doctrineFields.has(field)))
        throw issue(placements.get(row.key), row.when.kind, "uncontested prepared-response fields",
          "Choose an own event and do not write fields owned by a doctrine or override another native response.");
      return entry;
    }));
    for (const key of rows.keys()) if (!admitted.has(key))
      throw issue(placements.get(key), key, "referenced row", "Use the row in a doctrine or response, or remove it.");
  }
  function graph(bundle) {
    const roles = index(bundle.roles, "key", "$.roles"), nodes = index(bundle.nodes, "key", "$.nodes");
    const root = get(nodes, bundle.root, "$.root");
    const usedRoles = new Set(), inputs = new Map();
    const pathOf = new Map(bundle.nodes.map((n, i) => [n.key, `$.nodes[${i}]`]));
    const roleRef = (name, path) => { usedRoles.add(name); return get(roles, name, path); };
    bundle.roles.forEach((r, i) => {
      const path = `$.roles[${i}]`, count = r.kit.reduce((sum, k) => sum + k.count, 0);
      index(r.kit, "kind", `${path}.kit`);
      if (count > KIT_MODULE_LIMIT) throw issue(`${path}.kit`, count, KIT_MODULE_LIMIT, `Use at most ${KIT_MODULE_LIMIT} total modules per role.`);
      if (r.authoring?.allowedWrites.some(field => !WRITE_FIELDS.includes(field)))
        throw issue(`${path}.authoring.allowedWrites`, null, WRITE_FIELDS, "Choose known doctrine write fields.");
      programSemantics(r.program, r, `${path}.program`);
    });
    for (const n of bundle.nodes) {
      const path = pathOf.get(n.key);
      roleRef(n.leadRole, `${path}.leadRole`);
      const members = index(n.members, "key", `${path}.members`);
      const formations = index(n.formations, "key", `${path}.formations`);
      const bodyInputs = new Set(), selectedMembers = new Set();
      get(formations, n.defaultFormation, `${path}.defaultFormation`);
      n.members.forEach((m, i) => {
        const at = `${path}.members[${i}].part`;
        if (m.part.kind === "role") roleRef(m.part.role, `${at}.role`);
        else get(nodes, m.part.node, `${at}.node`);
      });
      n.formations.forEach((f, i) => {
        const at = `${path}.formations[${i}]`, { bodyInput, contactInput } = f.frame;
        if (bodyInput) bodyInputs.add(bodyInput);
        const input = bodyInput || contactInput, type = bodyInput ? "body" : "contact";
        if (input) {
          if (inputs.has(input) && inputs.get(input) !== type)
            throw issue(`${at}.frame.${type}Input`, input, inputs.get(input), "Use different names for body and contact inputs.");
          inputs.set(input, type);
        }
        index(f.slots, "member", `${at}.slots`);
        const positions = new Set();
        f.slots.forEach((slot, j) => {
          const loc = `${at}.slots[${j}]`;
          const member = get(members, slot.member, `${loc}.member`);
          selectedMembers.add(slot.member);
          const pos = `${slot.forwardKm},${slot.lateralKm}`;
          if (positions.has(pos)) throw issue(loc, pos, "distinct slot", "Move one of the coincident slots.");
          const r = roles.get(member.part.kind === "role" ? member.part.role : nodes.get(member.part.node).leadRole);
          if (pos === "0,0" && r?.program.rows?.some(row => row.writes.some(w => w.aim?.kind === "outward")))
            throw issue(loc, pos, "nonzero outward offset", "Move the slot away from the lead or author a fixed heading.");
          positions.add(pos);
        });
      });
      for (const key of members.keys()) if (!selectedMembers.has(key))
        throw issue(`${path}.members`, key, "selected in at least one formation", "Assign a slot in a formation or remove the member.");
      n.choose.forEach((rule, i) => {
        const at = `${path}.choose[${i}]`;
        get(formations, rule.formation, `${at}.formation`);
        if (!bodyInputs.has(rule.when.bodyInput))
          throw issue(`${at}.when.bodyInput`, rule.when.bodyInput, [...bodyInputs], "Declare this body input in a bodyNormal frame on this node.");
        if (rule.when.exitAltitudeKm <= rule.when.enterAltitudeKm)
          throw issue(`${at}.when.exitAltitudeKm`, rule.when.exitAltitudeKm, { above: rule.when.enterAltitudeKm },
            "Use an exit altitude above the entry altitude.");
      });
      index(n.coordinator || [], "key", `${path}.coordinator`);
      writerConflicts((n.coordinator || []).map((row, i) => {
        const at = `${path}.coordinator[${i}]`;
        checkQualification(row.when, `${at}.when`);
        if (row.members.count > row.members.keys.length)
          throw issue(`${at}.members.count`, row.members.count, row.members.keys.length, "Select at most the number of named members.");
        const { verb, doctrine } = row.dispatch;
        row.members.keys.forEach((key, j) => {
          const member = get(members, key, `${at}.members.keys[${j}]`);
          if (!member.link.verbs.includes(verb))
            throw issue(`${at}.dispatch.verb`, verb, member.link.verbs, "Choose a verb predeclared by every selected member.");
          if (doctrine !== undefined) {
            const role = roles.get(member.part.kind === "role" ? member.part.role : nodes.get(member.part.node).leadRole);
            get(index(role?.program.doctrines || [], "key", at), doctrine, `${at}.dispatch.doctrine`);
          }
        });
        const stream = verb === "clear-cue" ? "cue" : verb === "resume-slot" || verb === "recall" ? "flight" : verb;
        return { ...row, path: at, writes: row.members.keys.map(key => `${key}.${stream}`) };
      }));
    }
    const active = new Set(), reached = new Set(), counts = new Map();
    function size(node, depth) {
      const path = pathOf.get(node.key);
      if (active.has(node.key)) throw issue(path, node.key, "acyclic tree", "Remove the node reference that returns to this ancestor.");
      if (depth > 3) throw issue(path, depth, 3, "Flatten the nested node reference.");
      const memo = `${node.key}:${depth}`;
      if (counts.has(memo)) return counts.get(memo);
      active.add(node.key); reached.add(node.key);
      const sizes = new Map(node.members.map((m, i) => {
        if (m.part.kind === "node") return [m.key, 1 + size(nodes.get(m.part.node), depth + 1)];
        if (depth === 3) throw issue(`${path}.members[${i}]`, depth + 1, 3, "Flatten the nested child hull.");
        return [m.key, 1];
      }));
      const worst = Math.max(...node.formations.map(f => f.slots.reduce((sum, s) => sum + sizes.get(s.member), 0)));
      if (worst > 16) throw issue(`${path}.formations`, worst, 16, "Reduce the largest selected tree, including repeated child definitions.");
      active.delete(node.key); counts.set(memo, worst);
      return worst;
    }
    size(root, 1);
    for (const key of nodes.keys()) if (!reached.has(key))
      throw issue(pathOf.get(key), key, "reachable node", "Connect this node to the root or remove it.");
    for (const key of roles.keys()) if (!usedRoles.has(key))
      throw issue("$.roles", key, "reachable role", "Assign this kit to a node or member, or remove it.");
  }
  function byteCount(raw) {
    let bytes = 0;
    for (let i = 0; i < raw.length; i++) {
      const code = raw.codePointAt(i);
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (code > 0xffff) i++;
    }
    return bytes;
  }
  function cap(bytes) {
    if (bytes > MAX_BYTES) throw issue("$", bytes, MAX_BYTES, "Reduce the portable UTF-8 payload before parsing.", "PATTERN_SIZE", 413);
  }
  function parseJSON(raw) {
    if (typeof raw !== "string") throw issue("$", summary(raw), "UTF-8 JSON text", "Supply the encoded JSON payload.");
    cap(byteCount(raw));
    try { return JSON.parse(raw); }
    catch { throw issue("$", "malformed JSON", "JSON", "Correct the JSON syntax."); }
  }
  function validate(bundle) {
    check(def("Bundle"), bundle, "$");
    cap(byteCount(JSON.stringify(bundle)));
    graph(bundle);
    return bundle;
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
  return Object.freeze({ FORMAT, MAX_BYTES, KIT_MODULE_LIMIT, KINDS, SYSTEMS, LINK_VERBS, WRITE_FIELDS, effectiveWrite, jsonSchema, programSchema, issue, parseJSON, launchable, patternKit,
    validate, parse: raw => validate(parseJSON(raw)), validateProgram: program => { check(def("ProgramRecipe"), program, "$.program"); return program; } });
});
