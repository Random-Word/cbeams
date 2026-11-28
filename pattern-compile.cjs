"use strict";
const { createHash, randomUUID } = require("node:crypto");
const Schema = require("./pattern-schema.js");
const Doctrine = require("./captain-doctrine.cjs");
const Captain = require("./captain-model.js");
const Commands = require("./play-commands.js");
const Game = require("./game-model.js");
const System = require("./system-model.js");
const Spectral = require("./spectral-law.js");
const { runBoundedJob } = require("./bounded-compile-job.cjs");

const LOWERING = "cbeams.pattern.lowered/1", DISPATCH = "cbeams.pattern.dispatch/1";
const FIXTURES = Object.freeze(["no-cue", "bearing-only", "noisy-range", "suspected-payload", "expired-cue", "loss"]);
const OWN_EVENTS = { damage: "damage", flightFailed: "flight-failed", incomingBeams: "incoming-beams" };
const slug = /^[a-z][a-z0-9_-]{0,31}(?![\s\S])/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const issue = Schema.issue;

function literal(value) {
  if (Array.isArray(value)) return `[${value.map(literal).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${literal(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
const hash = value => createHash("sha256").update(literal(value)).digest("hex");
function staticWrite(w) {
  const { system, fields } = Schema.effectiveWrite(w);
  if (system === "flight") return { flight: fields[0].value };
  return { systems: { [system]: Object.fromEntries(fields.filter(f => f.behavior === "set").map(f => [f.key, f.value])) } };
}
function writeSource(w) {
  const { system, fields, gate } = Schema.effectiveWrite(w);
  if (system === "flight") return `${fields[0].value.mode === "burn" ? 'h("drive")' : "true"}&&p.push(${literal({ flight: fields[0].value })});`;
  const entries = [], condition = `h(${literal(system)})` +
    (gate === "outward" ? "&&q&&q.outwardHeading!==null" : gate === "cue" ? "&&c" : "");
  for (const { key, behavior, value } of fields) {
    const expr = behavior === "set" ? literal(value) : behavior === "outward" ? "q.outwardHeading" :
      behavior === "cue" ? "c.id" : undefined;
    if (expr !== undefined) entries.push(`${literal(key)}:${expr}`);
  }
  return `${condition}&&p.push({systems:{${literal(system)}:{${entries.sort().join(",")}}}});`;
}
function guard(when, key) {
  if (when.kind === "default") return "true";
  if (when.kind === "lostHardware") return `!h(${literal(when.moduleKind)})`;
  const { enterMarginKm: enter, exitMarginKm: exit, maxAgeSeconds: age, maxSigmaKm: sigma } = when;
  const prior = `b&&b.observedAt<d.observedAt&&b.age<=${age}&&b.sigmaKm!==null&&b.sigmaKm<=${sigma}`;
  const boundary = when.trigger === "crossing" ? `d.boundaryKm<=0&&${prior}&&b.boundaryKm>0` :
    `(d.boundaryKm<=${enter}||(${prior}&&b.boundaryKm<=${enter}&&d.boundaryKm<${exit}))`;
  const band = when.kind === "assignedBandCue" ?
    `&&c.has(${literal(when.band)},${when.minConfidence})&&c.bands[${literal(when.band)}].age!==null&&c.bands[${literal(when.band)}].age<=${age}` : "";
  return `c&&(d.conditions?d.conditions[${literal(key)}]:c.ranged&&c.age!==null&&c.age<=${age}&&c.sigma!==null&&c.sigma<=${sigma}&&` +
    `d.boundaryKm!=null&&(${boundary})${band})`;
}
const usesCue = rows => rows.some(r => r.when.kind === "assignedBoundaryCue" || r.when.kind === "assignedBandCue");
function source(rows) {
  const cue = usesCue(rows), outward = rows.some(r => r.writes.some(w => w.aim?.kind === "outward"));
  const header = (cue || outward ? "const q=s.pattern;" : "") +
    (cue ? "const d=q&&q.directive,c=d&&d.contact,b=d&&d.previous;" : "");
  const writes = rows.map(r => `if(${guard(r.when, r.key)}){${r.writes.map(writeSource).join("")}}`).join("\n");
  return `(s)=>{${header}const h=k=>s.modules(k).length>0,p=[];\n${writes}\nreturn s.merge(p);}`;
}
function response(row) {
  return { id: row.key, when: OWN_EVENTS[row.when.kind], description: `Pattern response: ${row.key}`,
    ...(row.when.kind === "damage" ? { minHpLoss: row.when.minHpLoss } : {}),
    orders: Doctrine.merge(row.writes.map(staticWrite)) };
}
function rejectLowering(error, path) {
  if (error.code?.startsWith("PATTERN_")) throw error;
  const diagnostic = error.issues?.[0], field = error.field || diagnostic?.path;
  const actual = diagnostic?.actual ?? diagnostic?.code ?? error.code ?? "invalid output";
  const bound = diagnostic?.code === "BUDGET_EXCEEDED" ? diagnostic.budget : diagnostic?.min !== undefined || diagnostic?.max !== undefined ?
    { min: diagnostic.min ?? null, max: diagnostic.max ?? null } : "existing captain and game order limits";
  throw issue(field ? `${path}.${field}` : path, actual, bound,
    String(diagnostic?.message || error.message || "Simplify the generated program.").slice(0, 240), "PATTERN_LOWERING");
}
function lowerRole(role, path, rulesVersion) {
  const minimumRulesVersion = minimumRoleRules(role);
  rulesVersion ??= minimumRulesVersion;
  const p = role.program, rows = new Map((p.rows || []).map(r => [r.key, r]));
  const systems = Doctrine.merge((p.systems || []).map(staticWrite)).systems || {};
  const doctrines = (p.doctrines || []).map(d => ({ id: d.key, source: source(d.rows.map(key => rows.get(key))),
    ...(d.fuel === undefined ? {} : { fuel: d.fuel }) }));
  if (doctrines.length > 8) throw issue(`${path}.doctrines`, doctrines.length, 8, "Remove unused named doctrines.", "PATTERN_LOWERING");
  const fuel = doctrines.reduce((sum, d) => sum + (d.fuel ?? Doctrine.DEFAULT_FUEL), 0);
  if (fuel > Doctrine.SECOND_FUEL) throw issue(`${path}.doctrines`, fuel, Doctrine.SECOND_FUEL,
    "Reduce total declared doctrine fuel so switching cannot oversubscribe a hull-second.", "PATTERN_LOWERING");
  doctrines.forEach((d, i) => {
    if (d.source.length > 8000) throw issue(`${path}.doctrines[${i}].source`, d.source.length, 8000,
      "Shorten this doctrine or split disjoint postures into separate named doctrines.", "PATTERN_LOWERING");
  });
  const writes = (p.rows || []).flatMap(r => r.writes);
  const authority = {
    flightModes: [...new Set(writes.filter(w => w.system === "flight").map(w => w.template.kind))].sort(),
    systems: [...new Set(writes.filter(w => w.system !== "flight").map(w => w.system))].sort(),
  };
  const program = { mode: "hold", orders: "Execute the reviewed local pattern policy.", fallback: "continue", authority,
    reviewSeconds: p.reviewSeconds ?? 15, responses: (p.responses || []).map(key => response(rows.get(key))),
    ...(doctrines.length ? { doctrines, doctrine: p.doctrine, doctrineDwellSeconds: p.doctrineDwellSeconds ?? 30 } : {}) };
  const requiredCapabilities = [
    ...(usesCue([...rows.values()]) ? ["cue-link"] : []),
    ...(writes.some(w => w.aim?.kind === "outward") ? ["station"] : []),
  ];
  const lowered = { key: role.key, systems, program, requiredCapabilities,
    ...(minimumRulesVersion > 20 ? { minimumRulesVersion } : {}), conditions: [...rows.values()]
    .filter(row => usesCue([row])).map(({ key, when }) => ({ key, when })) };
  try {
    Captain.validateProgram(program);
    const packet = fixturePacket(role, {}, "no-cue");
    const check = (patch, own = packet.own) => {
      if (patch.flight) Commands.validate(patch.flight, Commands.flight, "flight");
      System.validateReflexSystems({ rulesVersion }, own, patch, System.planDoctrineMissions(own, patch));
    };
    check({ systems });
    packet.own.systems = mergeSystems(packet.own.systems, systems);
    for (const r of program.responses) {
      Captain.authorize({ kind: "propose", orders: r.orders }, { ...packet, standingOrders: program });
      check(r.orders);
    }
    for (const f of FIXTURES) {
      const packet = fixturePacket(role, systems, f);
      exercisePacket(lowered, packet, f, patch => check(patch, packet.own));
    }
    for (const [i, definition] of doctrines.entries()) {
      const authored = p.doctrines[i].rows.map(key => rows.get(key));
      const local = { ...program, doctrine: definition.id, doctrines: [definition] };
      for (const witness of witnesses(role, systems, authored))
        Captain.validateDoctrines(local, witness, patch => check(patch, witness.own));
    }
  } catch (error) { rejectLowering(error, path); }
  return lowered;
}
function lower(bundle) {
  Schema.validate(bundle);
  return lowerAdmitted(bundle);
}
function minimumRoleRules({ program }) {
  return [...(program.systems || []), ...(program.rows || []).flatMap(row => row.writes)].some(write =>
    write.system === "deceiver" && (write.allocation !== undefined ||
      (write.concealBands?.length ?? 0) + (write.projectBands?.length ?? 0) > 3)) ? 21 : 20;
}
function lowerAdmitted(bundle) {
  const { root, title } = bundle;
  const rulesVersion = Math.max(20, ...bundle.roles.map(minimumRoleRules));
  const roles = bundle.roles.map((role, i) => ({ ...lowerRole(role, `$.roles[${i}].program`, rulesVersion),
    label: role.label, kit: structuredClone(role.kit) }));
  const nodes = bundle.nodes.map(({ coordinator = [], ...node }) => {
    const verbs = node.members.flatMap(m => m.link.verbs);
    const requiredCapabilities = [
      ...(node.formations.some(f => f.frame.kind !== "map") ? ["dynamic-frame"] : []),
      ...(node.choose.length ? ["auto-variant"] : []),
      ...(node.members.some(m => m.part.kind === "node") ? ["nested-detach"] : []),
      ...(node.formations.some(f => f.slots.length) ? ["station"] : []),
      ...(node.members.length && (node.recall.beforeLeadFlight === "recall" || verbs.includes("recall")) ? ["recall"] : []),
      ...(verbs.length ? ["command-link"] : []),
      ...(verbs.some(verb => verb === "cue" || verb === "clear-cue") ? ["cue-link"] : []),
      ...(coordinator.length ? ["coordinator"] : []),
    ].sort();
    return { ...structuredClone(node), requiredCapabilities,
      dispatch: coordinator.map(row => ({ format: DISPATCH, ...structuredClone(row) })) };
  });
  return { format: LOWERING, rulesVersion, title, root, roles, nodes,
    requiredCapabilities: [...new Set([...roles, ...nodes].flatMap(p => p.requiredCapabilities))].sort() };
}
function mergeSystems(defaults, overrides) {
  const systems = { ...defaults };
  for (const [type, patch] of Object.entries(overrides)) systems[type] = Commands.mergeMission(systems[type], patch);
  return systems;
}
function fixturePacket(role, systems, name) {
  const time = 20, fixtureId = "fixture-contact";
  const kit = Object.fromEntries(role.kit.map(k => [k.kind, k.count]));
  const lost = new Set(name === "loss" ? [kit.sensor ? "sensor" : role.kit[0].kind, ...(kit.drive ? ["drive"] : [])] : []);
  const inventory = role.kit.flatMap(k => Array.from({ length: k.count }, (_, i) =>
    ({ id: `fixture-${k.kind}-${i}`, type: k.kind, hp: lost.has(k.kind) ? 0 : 10, maxHp: 10 })));
  const firstDriveLoss = !!kit.drive && !inventory.some(m => m.type === "drive" && m.hp > 0);
  const hasCue = !["no-cue", "loss"].includes(name);
  const contact = { id: fixtureId, observationId: 1, kind: name === "bearing-only" ? "bearing" : "track",
    layer: 0, epoch: 19, deliveredAt: 19.5, ...(name === "bearing-only" ? { bearing: .25, bearingSigma: .1 } :
      { x: 995, y: 0, vx: 0, vy: 0, positionSigma: name === "noisy-range" ? 300 : 2 }),
    ...(name === "suspected-payload" ? { bands: { warhead: { epoch: 19, confidence: .9, presentEpoch: 19, presentConfidence: .9 } } } : {}) };
  return { time, own: { id: "fixture-own", layer: 0, x: 0, y: 0, vx: 0, vy: 0, inventory,
    systems: mergeSystems(Game.defaultOrders({ modules: kit }), systems) },
  contacts: hasCue ? [contact] : [], actions: [], hpLoss: inventory.reduce((sum, m) => sum + m.maxHp - m.hp, 0), firstDriveLoss,
  events: lost.size ? ["damage", "capability-lost"] : [],
  pattern: { revision: name, slot: { member: "fixture-slot", forwardKm: 1000, lateralKm: 0 }, outwardHeading: 0,
    directive: hasCue ? { contactId: fixtureId, deliveredAt: 19.75, expiresAt: name === "expired-cue" ? 20 : 80,
      observationId: 1, observedAt: 19, estimate: Doctrine.patternEstimateStamp(contact), boundaryKm: -5,
      previous: { contactId: fixtureId, observedAt: 18, boundaryKm: 5, sigmaKm: 2 } } : null } };
}
// Every loss predicate can overlap with the others and with a qualified cue.
// Zero-age, zero-sigma estimates qualify the tightest within/crossing gates.
function* witnesses(role, systems, rows) {
  const losses = [...new Set(rows.filter(r => r.when.kind === "lostHardware").map(r => r.when.moduleKind))];
  const cues = rows.map(r => r.when).filter(w => w.kind === "assignedBoundaryCue" || w.kind === "assignedBandCue");
  if (!losses.length && !cues.length) return;
  const time = Math.min(.05, ...cues.map(w => w.maxAgeSeconds).filter(age => age > 0));
  const bands = Object.fromEntries(cues.filter(w => w.band).map(({ band }) => [band,
    { epoch: time, confidence: 1, presentEpoch: time, presentConfidence: 1 }]));
  for (let mask = 0; mask < 2 ** losses.length; mask++) {
    const packet = fixturePacket(role, systems, "no-cue");
    const lost = new Set(losses.filter((_, i) => mask & (1 << i)));
    for (const m of packet.own.inventory) if (lost.has(m.type)) m.hp = 0;
    if (mask) yield packet;
    if (!cues.length) continue;
    const cue = fixturePacket(role, systems, "suspected-payload");
    cue.own = packet.own;
    cue.time = time;
    const contact = cue.contacts[0], directive = cue.pattern.directive;
    Object.assign(contact, { epoch: time, deliveredAt: time, positionSigma: 0, bands });
    Object.assign(directive, { observedAt: time, deliveredAt: time, estimate: Doctrine.patternEstimateStamp(contact),
      previous: { ...directive.previous, observedAt: 0, sigmaKm: 0 } });
    yield cue;
    if (cues.some(w => w.trigger === "crossing")) {
      // Within policies can also coexist without the crossing policies.
      yield { ...cue, pattern: { ...cue.pattern, directive: { ...directive, previous: null } } };
    }
  }
}
function exercise(role, lowered, name, check) {
  return exercisePacket(lowered, fixturePacket(role, lowered.systems, name), name, check);
}
function exercisePacket({ program }, packet, name, check) {
  const projected = Captain.capabilityProgram(program, packet.own, packet.firstDriveLoss);
  return { fixture: name,
    doctrines: Captain.validateDoctrines(program, packet, check),
    responses: projected.responses.filter(r => packet.events.includes(r.when) && (r.minHpLoss ?? 0) <= packet.hpLoss)
      .map(r => { check?.(r.orders); return { id: r.id, patch: r.orders }; }) };
}
function runFixture(bundle, roleKey, name) {
  const { role, i } = select(bundle, roleKey);
  if (!FIXTURES.includes(name)) throw issue("$.fixture", name, FIXTURES, "Choose a named synthetic fixture.");
  return exercise(role, lowerRole(role, `$.roles[${i}].program`), name);
}
function select(bundle, roleKey) {
  Schema.validate(bundle);
  const i = bundle.roles.findIndex(r => r.key === roleKey);
  if (i < 0) throw issue("$.roleKey", roleKey, bundle.roles.map(r => r.key), "Select a role in this bundle.");
  return { role: bundle.roles[i], i };
}
const exact = (value, required, optional = [], path = "$") => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw issue(path, typeof value, "object", "Supply a JSON record.");
  for (const k of Object.keys(value)) if (!required.includes(k) && !optional.includes(k))
    throw issue(`${path}.${k.slice(0, 64)}`, k.slice(0, 64), [...required, ...optional], "Remove the unknown field.");
  for (const k of required) if (!Object.hasOwn(value, k))
    throw issue(`${path}.${k}`, null, "required", "Supply this field.");
};
const draftFields = ["draftId", "draftRevision", "bundle", "roleKey"];
function draft(input) {
  if (typeof input.draftId !== "string" || !slug.test(input.draftId) && !uuid.test(input.draftId))
    throw issue("$.draftId", typeof input.draftId, "an ASCII slug or UUID", "Use a bounded draft identifier.");
  if (!Number.isSafeInteger(input.draftRevision) || input.draftRevision < 0)
    throw issue("$.draftRevision", typeof input.draftRevision === "number" ? input.draftRevision : null,
      [0, Number.MAX_SAFE_INTEGER], "Supply a nonnegative draft revision.");
  if (typeof input.roleKey !== "string" || !slug.test(input.roleKey))
    throw issue("$.roleKey", null, "role key", "Use a declared role slug.");
  return select(input.bundle, input.roleKey);
}
const nearest = {
  "certain-missile": ["assignedBandCue", "Use fresh warhead-band evidence with a minimum confidence and a qualified boundary estimate; it does not prove a missile."],
  "hidden-target": ["assignedBoundaryCue", "Use a fresh ranged estimate delivered to this receiver, with age and uncertainty limits."],
  "inferred-intent": ["assignedBoundaryCue", "Use a qualified delivered boundary estimate instead of inferring intent."],
};
function unsupported(name) {
  const [condition, repair] = nearest[name];
  return issue("$.intent", name, condition, repair, "PATTERN_UNSUPPORTED");
}
const proposalSchema = Object.freeze({ $schema: Schema.programSchema.$schema, $defs: Schema.programSchema.$defs, anyOf: [
  { type: "object", properties: { program: { $ref: "#/$defs/ProgramRecipe" } }, required: ["program"], additionalProperties: false },
  { type: "object", properties: { unsupported: { enum: Object.keys(nearest) } }, required: ["unsupported"], additionalProperties: false },
] });
function fieldPolicy(p, field, allowed) {
  const write = writes => writes.flatMap(w => {
    const { fields, gate } = Schema.effectiveWrite(w);
    return fields.filter(f => f.permission === field && !allowed.includes(f.impliedBy))
      .map(({ key, value, behavior }) => ({ key, value, behavior, gate: gate ?? null }));
  });
  const rows = new Map((p.rows || []).map(r => [r.key, r]));
  const project = keys => (keys || []).flatMap(key => {
    const r = rows.get(key);
    if (!r) return [];
    const values = write(r.writes);
    return values.length ? [{ when: r.when, subject: r.subject, values }] : [];
  });
  const base = write(p.systems || []), responses = project(p.responses);
  const doctrines = (p.doctrines || []).flatMap(d => {
    const policies = project(d.rows);
    return policies.length ? [{ id: d.key, fuel: d.fuel ?? Doctrine.DEFAULT_FUEL, policies }] : [];
  });
  return { base, responses, doctrines,
    ...(responses.length || doctrines.length ? { reviewSeconds: p.reviewSeconds ?? 15 } : {}),
    ...(doctrines.length ? { initial: p.doctrine ?? null, dwell: p.doctrineDwellSeconds ?? 30 } : {}) };
}
function providerResult(result, allowed, existing) {
  if (typeof result === "string") result = Schema.parseJSON(result);
  exact(result, [], ["program", "unsupported"]);
  if (Object.hasOwn(result, "unsupported")) {
    if (Object.keys(result).length !== 1 || !Object.hasOwn(nearest, result.unsupported))
      throw issue("$.unsupported", null, Object.keys(nearest), "Return one supported refusal reason.");
    throw unsupported(result.unsupported);
  }
  if (!Object.hasOwn(result, "program")) throw issue("$.program", null, "ProgramRecipe", "Return structured policy rows.");
  const p = Schema.validateProgram(result.program);
  for (const field of Schema.WRITE_FIELDS) {
    if (!allowed.includes(field) && literal(fieldPolicy(p, field, allowed)) !== literal(fieldPolicy(existing, field, allowed)))
      throw issue("$.program", field, allowed, "Preserve this existing policy unchanged or explicitly allow editing it.", "PATTERN_AUTHORITY");
  }
  return structuredClone(p);
}
function authorFixture(role, name) {
  const packet = fixturePacket(role, {}, name), contact = packet.contacts[0], cue = packet.pattern.directive;
  const payload = contact && Spectral.bandEvidence(contact.bands, "warhead", packet.time);
  return { name, lostHardware: [...new Set(packet.own.inventory.filter(m => !m.hp).map(m => m.type))], hpLoss: packet.hpLoss,
    events: packet.events, firstDriveLoss: packet.firstDriveLoss, cue: contact ? { kind: contact.kind, ageSeconds: packet.time - contact.epoch,
      expiresInSeconds: cue.expiresAt - packet.time, positionSigmaKm: contact.positionSigma ?? null,
      boundaryKm: contact.kind === "track" ? cue.boundaryKm : null,
      priorBoundaryKm: contact.kind === "track" ? cue.previous.boundaryKm : null, warheadConfidence: payload.confidence } : null };
}
function fakeProvider(propose) {
  return (input, context) => typeof propose === "function" ? propose(input, context) : structuredClone(propose);
}
function createCompiler({ provider, timeoutMs = 150000, capacity = 32, concurrency = 4 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000 ||
      !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 64 ||
      !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8 ||
      provider !== undefined && typeof provider !== "function") throw new TypeError("Invalid workshop compiler configuration.");
  const jobs = new Map(), latest = new Map(), lanes = new Map();
  let closed = false;
  const stale = () => issue("$.jobId", "stale or unavailable", "latest job for this draft",
    "Review the current draft again.", "PATTERN_STALE_JOB", 409);
  const status = j => ({ jobId: j.id, roleKey: j.roleKey, draftId: j.draftId, draftRevision: j.draftRevision,
    status: j.status, ...(j.deadline ? { deadline: j.deadline, remainingMs: Math.max(0, j.deadline - Date.now()) } : {}),
    ...(j.resultRevision ? { resultRevision: j.resultRevision } : {}), ...(j.error ? { error: structuredClone(j.error) } : {}) });
  function jobFor(scope, id) {
    const j = jobs.get(id);
    if (!j || j.scope !== scope || latest.get(j.lane) !== id) throw stale();
    return j;
  }
  function finish(j, bundle, roleIndex, admitted = false) {
    const lowered = (admitted ? lowerAdmitted : lower)(bundle), exactOut = lowered.roles[roleIndex];
    j.result = { bundle, lowered: exactOut,
      dispatch: lowered.nodes.filter(n => n.leadRole === j.roleKey && n.dispatch.length).map(n => ({ node: n.key, rows: n.dispatch })),
      fixtures: FIXTURES.map(name => exercise(bundle.roles[roleIndex], exactOut, name)) };
    j.resultRevision = hash(bundle);
    j.status = "ready";
  }
  const deadlineError = (kind, actual) => issue("$.intent", actual, { timeoutMs },
    "Retry the current draft or edit structured rows.", kind, 409);
  const timedOut = () => deadlineError("PATTERN_COMPILE_TIMEOUT", "timed out");
  const cancelled = () => deadlineError("PATTERN_COMPILE_CANCELLED", "superseded or stopped");
  function discardQueued(lane, error) {
    const queued = lane?.queued;
    if (!queued) return;
    lane.queued = null;
    clearTimeout(queued.wait);
    queued.stop.abort();
    queued.fail(error);
  }
  function invoke(lane, j) {
    if (closed) return j.fail(cancelled());
    const remaining = j.deadline - Date.now();
    if (remaining <= 0) return j.fail(timedOut());
    lane.running = j;
    lanes.set(j.lane, lane);
    j.done = runBoundedJob(j, { timeoutMs: remaining, timeout: timedOut, cancelled }, j.invoke, j.accept).catch(j.fail);
    const drained = () => {
      lane.running = null;
      lanes.delete(j.lane);
      const queued = lane.queued;
      if (!queued) return;
      lane.queued = null;
      clearTimeout(queued.wait);
      invoke(lane, queued);
    };
    j.invocation.then(drained, drained);
  }
  function start(scope, input, mode) {
    if (closed) throw issue("$", "closed", "running compiler", "Reopen the workshop.", "PATTERN_COMPILE_CLOSED", 503);
    exact(input, mode === "provider" ? [...draftFields, "intent", "allowedWrites"] : draftFields);
    const { role, i } = draft(input);
    const { draftId, draftRevision, roleKey } = input, lane = `${scope}:${draftId}`;
    const prior = jobs.get(latest.get(lane)), execution = lanes.get(lane);
    if (prior && draftRevision < prior.draftRevision) throw stale();
    if (mode === "provider") {
      if (typeof input.intent !== "string" || !input.intent.trim() || input.intent.length > 4000)
        throw issue("$.intent", typeof input.intent === "string" ? input.intent.length : null, [1, 4000], "Supply bounded intent text.");
      const allowed = input.allowedWrites;
      if (!Array.isArray(allowed) || allowed.length > Schema.WRITE_FIELDS.length || new Set(allowed).size !== allowed.length ||
          allowed.some(field => !Schema.WRITE_FIELDS.includes(field)))
        throw issue("$.allowedWrites", null, Schema.WRITE_FIELDS, "Select a unique list of fields the provider may propose.");
      if (/\b(?:certain|confirmed|definite|actual|true)\s+(?:enemy\s+)?missile\b/i.test(input.intent))
        throw unsupported("certain-missile");
      if (!provider) throw issue("$.intent", "offline", "configured workshop provider",
        "Edit structured rows and review them without a provider.", "PATTERN_COMPILE_UNAVAILABLE", 503);
      if (!execution && lanes.size >= concurrency)
        throw issue("$", lanes.size, concurrency, "Wait for a pending compile to finish.", "PATTERN_COMPILE_CAPACITY", 429);
    }
    if (!prior && jobs.size >= capacity) {
      const old = [...jobs.values()].find(j => j.status !== "compiling");
      if (!old) throw issue("$", jobs.size, capacity, "Wait for a pending compile to finish.", "PATTERN_COMPILE_CAPACITY", 429);
      jobs.delete(old.id); latest.delete(old.lane);
    }
    prior?.stop.abort();
    execution?.running.stop.abort();
    discardQueued(execution, cancelled());
    if (prior) jobs.delete(prior.id);
    const bundle = structuredClone(input.bundle), j = { id: randomUUID(), draftId, draftRevision, roleKey, lane, scope,
      base: hash(bundle), stop: new AbortController(), status: "compiling" };
    jobs.set(j.id, j); latest.set(lane, j.id);
    const failed = error => {
      j.status = "failed";
      j.error = error.code?.startsWith("PATTERN_") && error.issues ?
        { code: error.code, issues: error.issues } : { code: "PATTERN_COMPILE_FAILED", issues: [{
          path: "$.intent", actual: null, bound: null, repair: "The compiler failed to prepare a proposal. Retry or review structured rows." }] };
    };
    if (mode === "manual") {
      try { finish(j, bundle, i, true); } catch (error) { failed(error); }
    } else {
      j.deadline = Date.now() + timeoutMs;
      const allowed = [...input.allowedWrites];
      const { authoring: _, ...recipe } = role;
      const authoring = { format: Schema.FORMAT, rulesVersion: 20, role: structuredClone(recipe), intent: input.intent, allowedWrites: [...allowed],
        formations: bundle.nodes.flatMap(node => node.formations.filter(formation => node.leadRole === roleKey ||
          formation.slots.some(slot => {
            const part = node.members.find(m => m.key === slot.member).part;
            return (part.kind === "role" ? part.role : bundle.nodes.find(n => n.key === part.node).leadRole) === roleKey;
          })).map(f => ({ node: node.key, formation: f.key, frame: structuredClone(f.frame), zone: structuredClone(f.zone) }))),
        fixtures: FIXTURES.map(name => authorFixture(role, name)) };
      j.fail = failed;
      j.invoke = async signal => {
        try { return await provider(authoring, { signal, timeoutMs, schema: structuredClone(proposalSchema) }); }
        catch (error) {
          const causes = new Map([
            ["MODULE_NOT_FOUND", "A compiler dependency is missing"], ["ERR_MODULE_NOT_FOUND", "A compiler dependency is missing"],
            ["ECONNREFUSED", "The compiler service refused the connection"], ["ETIMEDOUT", "The compiler service timed out"],
            ["ENOTFOUND", "The compiler service address could not be resolved"], [401, "Compiler authentication failed"],
            [403, "Compiler access was denied"], [429, "The compiler service is rate limited"],
          ]);
          const cause = causes.get(error?.code) || causes.get(error?.status) || "The compiler service failed to return a proposal";
          throw issue("$.intent", null, null, `${cause}. Retry or review structured rows.`, "PATTERN_COMPILE_FAILED", 502);
        }
      };
      j.accept = result => {
        j.stop.signal.throwIfAborted();
        bundle.roles[i].program = providerResult(result, allowed, bundle.roles[i].program);
        finish(j, bundle, i);
      };
      if (execution) {
        execution.queued = j;
        j.wait = setTimeout(() => discardQueued(execution, timedOut()), timeoutMs);
      } else invoke({}, j);
    }
    return status(j);
  }
  return {
    compile: (scope, input) => start(scope, input, "provider"),
    reviewDraft: (scope, input) => start(scope, input, "manual"),
    cancel(scope, id) {
      const j = jobFor(scope, id);
      if (j.status === "compiling") {
        const lane = lanes.get(j.lane);
        if (lane?.queued === j) discardQueued(lane, cancelled());
        else j.stop.abort();
      }
      return status(j);
    },
    review(scope, id, fixture) {
      const j = jobFor(scope, id);
      if (fixture !== undefined && !FIXTURES.includes(fixture))
        throw issue("$.fixture", null, FIXTURES, "Choose a named synthetic fixture.");
      if (!j.result) return status(j);
      return { ...status(j), ...(fixture === undefined ? {
        program: structuredClone(j.result.bundle.roles.find(r => r.key === j.roleKey).program),
        lowered: structuredClone(j.result.lowered), dispatch: structuredClone(j.result.dispatch), fixtures: [...FIXTURES],
      } : { fixture: structuredClone(j.result.fixtures.find(f => f.fixture === fixture)) }) };
    },
    accept(scope, input) {
      exact(input, [...draftFields, "jobId", "resultRevision"]);
      const j = jobFor(scope, input.jobId);
      draft(input);
      if (j.status !== "ready" || j.roleKey !== input.roleKey || j.draftId !== input.draftId || j.draftRevision !== input.draftRevision ||
          j.resultRevision !== input.resultRevision || j.base !== hash(input.bundle)) throw stale();
      return { ...status(j), status: "accepted", bundle: structuredClone(j.result.bundle) };
    },
    async close() {
      closed = true;
      const pending = [];
      for (const lane of lanes.values()) {
        discardQueued(lane, cancelled());
        lane.running.stop.abort();
        pending.push(lane.running.done);
      }
      await Promise.allSettled(pending);
      jobs.clear(); latest.clear();
    },
  };
}

module.exports = { LOWERING, DISPATCH, FIXTURES, lower, lowerAdmitted, runFixture, createCompiler, fakeProvider, exact, uuid };
