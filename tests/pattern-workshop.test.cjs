"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const vm = require("node:vm");
const Schema = require("../pattern-schema.js");
const { lower, runFixture, createCompiler, fakeProvider, FIXTURES } = require("../pattern-compile.cjs");
const Doctrine = require("../captain-doctrine.cjs");
const { createLibrary } = require("../pattern-library.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { createGameServer } = require("../game-server.cjs");
const { createWorkshop } = require("../pattern-workshop.cjs");

const approach = { timeoutSeconds: 700, positionToleranceKm: 10, velocityToleranceKmS: 1 };
const recall = { beforeLeadFlight: "recall", timeoutSeconds: 1200 };
const qual = { enterMarginKm: 10, exitMarginKm: 30, maxAgeSeconds: 10, maxSigmaKm: 20, trigger: "within" };
const self = { kind: "self" }, cue = { kind: "cue" }, outward = { kind: "outward" };
const formation = (key, slots = [], frame = { kind: "map", angleRad: 0 }) => ({
  key, label: key, slots, frame, zone: { kind: "box", halfForwardKm: 1000, halfLateralKm: 1000 }, approach,
});
const linked = key => ({ key, part: { kind: "node", node: "ambusher" }, required: true,
  link: { verbs: ["cue", "clear-cue", "resume-slot", "recall"] } });
const node = (key, leadRole, members, formations, choose = []) =>
  ({ key, leadRole, members, formations, defaultFormation: formations[0].key, choose, recall });
function picketProgram() {
  return {
    systems: [{ system: "sensor", active: false, width: 2 * Math.PI }, { system: "laser", enabled: false }],
    rows: [
      { key: "baseline", when: { kind: "default" }, subject: self,
        writes: [{ system: "sensor", aim: outward, width: 2 * Math.PI },
          { system: "deceiver", aim: outward, effect: "conceal", concealBands: ["drive"], projectBands: [] }] },
      { key: "boundary", when: { kind: "assignedBoundaryCue", ...qual }, subject: self, overrides: ["baseline"],
        writes: [{ system: "sensor", aim: cue, width: .6 }, { system: "deceiver", aim: cue }, { system: "laser", aim: cue }] },
      { key: "payload", when: { kind: "assignedBandCue", ...qual, trigger: "crossing", band: "warhead", minConfidence: .5 },
        subject: { kind: "role", role: "picket" }, overrides: ["boundary"],
        writes: [{ system: "sensor", aim: cue, width: .4 }, { system: "deceiver", aim: outward }] },
      { key: "damage", when: { kind: "damage", minHpLoss: 5 }, subject: { kind: "hardware", system: "laser" },
        writes: [{ system: "laser", enabled: false }] },
    ],
    doctrines: [{ key: "picket", rows: ["baseline", "boundary", "payload"], fuel: 2000 }], doctrine: "picket",
    reviewSeconds: 10, doctrineDwellSeconds: 30, responses: ["damage"],
  };
}
function corners() {
  const keys = ["ne", "nw", "se", "sw"];
  const box = keys.map((member, i) => ({ member, forwardKm: i < 2 ? 1000 : -1000, lateralKm: i % 2 ? -1000 : 1000 }));
  const orbit = [
    { member: "ne", forwardKm: 1000, lateralKm: 1000 },
    { member: "nw", forwardKm: 1000, lateralKm: -1000 },
    { member: "se", forwardKm: 1400, lateralKm: 0 },
  ];
  const screen = node("screen", "carrier", keys.map(linked),
    [formation("box", box), formation("orbit-three", orbit, { kind: "bodyNormal", bodyInput: "primary" })],
    [{ when: { kind: "lowOrbit", bodyInput: "primary", enterAltitudeKm: 60, exitAltitudeKm: 90 },
      formation: "orbit-three", dwellSeconds: 10 }]);
  screen.coordinator = [{ key: "dispatch", when: { kind: "boundary", ...qual }, contact: "commanderPriority",
    zone: "thisFormation", members: { kind: "nearest", keys, count: 2 }, dispatch: { verb: "cue" },
    dwellSeconds: 30, cueLifetimeSeconds: 30 }];
  return structuredClone({ format: Schema.FORMAT, title: "Four corners", root: "screen",
    roles: [{ key: "carrier", label: "Carrier", kit: [{ kind: "drive", count: 1 }], program: {} },
      { key: "picket", label: "Picket", kit: ["deceiver", "laser", "sensor", "drive"].map(kind => ({ kind, count: 1 })),
        program: picketProgram() }],
    nodes: [screen, node("ambusher", "picket", [], [formation("leaf")])] });
}
async function scratch(t) {
  const dir = path.join(".test-work", "patterns", `test-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const diagnostic = (code, field = "") => e => e.code === code && e.issues[0].path.includes(field) &&
  Object.hasOwn(e.issues[0], "actual") && Object.hasOwn(e.issues[0], "bound") && !!e.issues[0].repair;
const draft = (bundle, draftRevision = 1) => ({ draftId: "test-draft", draftRevision, roleKey: "picket", bundle });

test("closed shared schema admits a nested four-corner bundle and browser parsing matches Node", async () => {
  const bundle = corners();
  assert.deepEqual(Schema.parse(JSON.stringify(bundle)), bundle);
  const browser = vm.createContext({ TextEncoder });
  for (const file of ["module-physics.js", "pattern-schema.js"])
    vm.runInContext(await fs.readFile(require.resolve(`../${file}`), "utf8"), browser);
  browser.raw = JSON.stringify(bundle);
  assert.equal(vm.runInContext("JSON.stringify(PatternSchema.parse(raw))", browser), browser.raw);
  const schema = Schema.jsonSchema;
  const queue = [schema];
  while (queue.length) {
    const key = queue.pop();
    if (key.type === "object") assert.equal(key.additionalProperties, false);
    if (key.$ref) assert.ok(schema.$defs[key.$ref.slice(8)]);
    queue.push(...Object.values(key).filter(x => x && typeof x === "object"));
  }
  assert.throws(() => Schema.parse("é".repeat(33000) + "{"), diagnostic("PATTERN_SIZE"));
  const unknown = corners();
  unknown.roles[1].program.rows[1].writes[0].targetId = "hidden-ship";
  assert.throws(() => Schema.validate(unknown), diagnostic("PATTERN_INVALID", "targetId"));
  unknown.roles[1].program.rows[1].writes[0] = { system: "sensor", aim: { kind: "certain" } };
  assert.throws(() => Schema.validate(unknown), diagnostic("PATTERN_INVALID", "aim.kind"));
});

test("admission checks selected graph depth, cycles, and repeated-reference variant expansion", () => {
  const cyclic = corners();
  cyclic.nodes[1].members.push({ ...linked("again"), part: { kind: "node", node: "screen" } });
  cyclic.nodes[1].formations[0].slots.push({ member: "again", forwardKm: 5, lateralKm: 0 });
  assert.throws(() => Schema.validate(cyclic), e => e.issues[0].bound === "acyclic tree");

  const expanded = corners(), child = expanded.nodes[1];
  for (let i = 0; i < 3; i++) child.members.push({ ...linked(`child${i}`), part: { kind: "role", role: "picket" } });
  const positions = child.members.map((m, i) => ({ member: m.key, forwardKm: i + 1, lateralKm: 0 }));
  child.formations[0].slots = positions;
  Schema.validate(expanded); // 4 * (1 + 3) is admitted.
  child.members.push({ ...linked("child3"), part: { kind: "role", role: "picket" } });
  child.formations.push(formation("more", [...positions, { member: "child3", forwardKm: 4, lateralKm: 0 }]));
  assert.throws(() => Schema.validate(expanded), e => e.issues[0].actual === 20 && e.issues[0].bound === 16);
  child.formations.pop();
  child.members.pop();
  child.members[0].part = { kind: "node", node: "second" };
  expanded.nodes.push(node("second", "picket", [{ ...linked("deep"), part: { kind: "node", node: "third" } }],
    [formation("more", [{ member: "deep", forwardKm: 1, lateralKm: 1 }])]), node("third", "picket", [], [formation("leaf")]));
  const tooDeep = e => e.issues[0].actual === 4 && e.issues[0].bound === 3;
  assert.throws(() => Schema.validate(expanded), tooDeep);
  expanded.nodes.pop();
  expanded.nodes[2].members[0].part = { kind: "role", role: "picket" };
  assert.throws(() => Schema.validate(expanded), tooDeep);
});

test("semantic errors identify overlapping writes, shared input types, and ungranted dispatch", () => {
  const bundle = corners();
  delete bundle.roles[1].program.rows[1].overrides;
  assert.throws(() => Schema.validate(bundle), e => e.issues[0].actual === "sensor.aim");
  bundle.roles[1].program.rows[1].overrides = ["baseline"];
  bundle.nodes[1].formations[0].frame = { kind: "contactBearing", contactInput: "primary" };
  assert.throws(() => Schema.validate(bundle), diagnostic("PATTERN_INVALID", "contactInput"));
  bundle.nodes[1].formations[0].frame.contactInput = "local-track";
  bundle.nodes[0].members[0].link.verbs = [];
  assert.throws(() => Schema.validate(bundle), diagnostic("PATTERN_INVALID", "dispatch.verb"));
  const width = corners(), { rows, doctrines } = width.roles[1].program;
  rows[1].writes = [{ system: "sensor", focusWidth: .5 }];
  delete rows[1].overrides;
  rows.splice(2, 1);
  doctrines[0].rows.pop();
  assert.throws(() => Schema.validate(width), e => e.issues[0].actual === "sensor.focusWidth");
});

test("the lowered doctrine exercises delivered evidence without granting fire authority by implication", () => {
  const bundle = corners();
  const compiled = lower(bundle);
  const { systems, program } = compiled.roles[1];
  assert.deepEqual(systems.laser, { enabled: false });
  assert.equal(program.mode, "hold");
  assert.equal(program.watch, undefined);
  assert.deepEqual(program.authority.flightModes, []);
  assert.equal(compiled.nodes[0].dispatch[0].dispatch.verb, "cue");
  assert.deepEqual(compiled.roles[1].requiredCapabilities, ["cue-link", "station"]);
  assert.deepEqual(compiled.nodes[0].requiredCapabilities,
    ["auto-variant", "command-link", "coordinator", "cue-link", "dynamic-frame", "nested-detach", "recall", "station"]);
  assert.deepEqual(compiled.requiredCapabilities, compiled.nodes[0].requiredCapabilities);
  const result = Object.fromEntries(FIXTURES.map(name => [name, runFixture(bundle, "picket", name)]));
  const expectedIdle = { systems: {
    sensor: { mode: "fixed", heading: 0, targetId: null, width: 2 * Math.PI },
    deceiver: { mode: "fixed", heading: 0, targetId: null, effect: "conceal", concealBands: ["drive"], projectBands: [], signalTargetId: "self" },
  } };
  for (const name of ["no-cue", "bearing-only", "noisy-range", "expired-cue"])
    assert.deepEqual(result[name].doctrines[0].patch, expectedIdle, name);
  const payload = result["suspected-payload"].doctrines[0].patch;
  assert.deepEqual(payload, { systems: { sensor: { ...expectedIdle.systems.sensor,
    mode: "track", targetId: "fixture-contact", width: .4 }, laser: { mode: "track", targetId: "fixture-contact" },
  deceiver: expectedIdle.systems.deceiver } });
  assert.equal(result.loss.doctrines[0].patch.systems.sensor, undefined);
  assert.deepEqual(result.loss.responses, [{ id: "damage", patch: { systems: { laser: { enabled: false } } } }]);
  assert.match(program.doctrines[0].source, /s\.pattern/);
});

test("expanded spectral pattern writes advertise v21 compatibility and retain automatic allocation", () => {
  const bundle = corners(), { program } = bundle.roles[1];
  const write = program.rows[0].writes.find(row => row.system === "deceiver");
  Object.assign(write, { concealBands: ["drive", "sensor", "laser", "shield"], projectBands: ["deceiver", "capture", "warhead"] });
  assert.equal(lower(bundle).rulesVersion, 21);
  delete write.concealBands; delete write.projectBands;
  write.allocation = "hide-identity";
  const compiled = lower(bundle);
  assert.equal(compiled.rulesVersion, 21);
  assert.equal(runFixture(bundle, "picket", "no-cue").doctrines[0].patch.systems.deceiver.allocation, "hide-identity");
});

test("rounded pattern arcs are clamped when lowering a beam write", () => {
  const bundle = corners(), { program } = bundle.roles[1];
  const sensor = program.rows[0].writes.find(row => row.system === "sensor");
  Object.assign(sensor, { width: 6.2832, focusWidth: 6.29 });
  const patch = runFixture(bundle, "picket", "no-cue").doctrines[0].patch.systems.sensor;
  assert.equal(patch.width, 2 * Math.PI);
  assert.equal(patch.focusWidth, 2 * Math.PI);
  assert.equal(sensor.width, 6.2832);
  sensor.width = 6.5;
  assert.throws(() => Schema.validate(bundle), diagnostic("PATTERN_INVALID", "width"));
});

test("first drive-loss fixture offers a damage burn and hold-fire while pruning dead-system writes", () => {
  const bundle = corners(), damage = bundle.roles[1].program.rows.at(-1);
  const burn = { kind: "burn", headingRad: 1, power: .5, seconds: 5 };
  damage.subject = self;
  damage.writes.push({ system: "sensor", active: true }, { system: "flight", template: burn });
  assert.deepEqual(runFixture(bundle, "picket", "loss").responses, [
    { id: "damage", patch: { systems: { laser: { enabled: false } },
      flight: { mode: "burn", heading: 1, power: .5, duration: 5 } } },
  ]);
});

test("doctrine pattern reads are receiver-local and a revision invalidates same-epoch inputs", () => {
  const packet = { time: 1, own: { x: 0, y: 0, layer: 0, inventory: [] },
    pattern: { revision: 1, outwardHeading: 0, secret: "hidden", slot: { member: "slot", shipId: "other" },
      directive: { contactId: "future", deliveredAt: 1, expiresAt: 20 } },
    contacts: [{ id: "future", epoch: 0, deliveredAt: 2, kind: "track", layer: 0, x: 1, y: 0 }] };
  const { pattern } = Doctrine.buildView(packet);
  assert.deepEqual(pattern, { outwardHeading: 0, slot: { member: "slot" }, directive: null });
  assert.notDeepEqual(Doctrine.inputs(packet, { time: true, pattern: true }),
    Doctrine.inputs({ ...packet, pattern: { ...packet.pattern, revision: 2 } }, { time: true, pattern: true }));
});

test("a newer or different delivered measurement cannot freshen an old inside boundary sample", () => {
  const { program: { doctrines: [definition] } } = lower(corners()).roles[1];
  const packet = { time: 20, own: { x: 0, y: 0, layer: 0, inventory: [{ id: "laser", type: "laser", hp: 10 }] },
    pattern: { directive: { contactId: "local", observedAt: 9, observationId: 1, deliveredAt: 9, expiresAt: 40, boundaryKm: -5 } },
    contacts: [{ id: "local", observationId: 2, measurementEpoch: 19, epoch: 20, deliveredAt: 19.5,
      kind: "track", layer: 0, x: 1200, y: 0, vx: 0, vy: 0, positionSigma: 2 }] };
  const { directive } = packet.pattern;
  directive.estimate = Doctrine.patternEstimateStamp(packet.contacts[0]);
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch, {});
  directive.observedAt = 19;
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch, {});
  directive.observationId = 2;
  directive.boundaryKm = 200;
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch, {});
  directive.boundaryKm = -5;
  packet.contacts[0].x = 995;
  directive.estimate = Doctrine.patternEstimateStamp(packet.contacts[0]);
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch.systems.laser, { mode: "track", targetId: "local" });
  // A new fusion of earlier rays can move the same track without changing the last ray.
  packet.contacts[0].x = 1200;
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch, {});
  packet.contacts[0].x = 995;
  packet.contacts[0]._evidence = [{ sourceId: "own", observationId: 1 }];
  assert.deepEqual(Doctrine.run(definition, packet, {}).patch, {});
});

test("lowering uses existing doctrine count, fuel and executed-fixture budgets", () => {
  const bundle = corners(), program = bundle.roles[1].program;
  const start = structuredClone(program.doctrines[0]);
  program.doctrines = Array.from({ length: 9 }, (_, i) => ({ ...start, key: i ? `d${i}` : start.key }));
  Schema.validate(bundle);
  assert.throws(() => lower(bundle), e => e.code === "PATTERN_LOWERING" && e.issues[0].bound === 8);
  program.doctrines = program.doctrines.slice(0, 3).map(d => ({ ...d, fuel: 10000 }));
  assert.throws(() => lower(bundle), e => e.code === "PATTERN_LOWERING" && e.issues[0].bound === Doctrine.SECOND_FUEL);
  program.doctrines = [{ ...start, fuel: 50 }];
  assert.throws(() => lower(bundle), diagnostic("PATTERN_LOWERING", "doctrines"));
  const manyWrites = structuredClone(program.rows[1].writes);
  manyWrites.push({ system: "flight", template: { kind: "burn", headingRad: 1, power: .7, seconds: 30 } });
  const when = structuredClone(program.rows[2].when);
  program.rows = Array.from({ length: 16 }, (_, i) => ({ key: `long-${i}`, when, subject: self, writes: manyWrites,
    ...(i ? { overrides: [`long-${i - 1}`] } : {}) }));
  program.responses = [];
  program.doctrines = [{ ...start, rows: program.rows.map(r => r.key) }];
  assert.throws(() => lower(bundle), e => e.code === "PATTERN_LOWERING" && e.issues[0].bound === 8000);
});

test("a reachable hardware loss outside the named fixtures must fit the complete doctrine's budget", () => {
  const bundle = corners(), role = bundle.roles[1];
  role.kit.push({ kind: "shield", count: 1 }, { kind: "warhead", count: 1 });
  role.program = { rows: [
    { key: "baseline", when: { kind: "default" }, subject: self, writes: [{ system: "laser", enabled: true }] },
    { key: "loss", when: { kind: "lostHardware", moduleKind: "warhead" }, subject: self, writes: [
      { system: "sensor", aim: { kind: "fixed", angleRad: 0 }, active: false, width: .6 },
      { system: "shield", enabled: true, strategy: "cycle", schedule: { period: 5, duty: .5, phase: 0 } },
      { system: "deceiver", effect: "conceal", concealBands: ["drive", "sensor"], projectBands: ["warhead"],
        aim: { kind: "fixed", angleRad: 0 } },
    ] },
  ], doctrines: [{ key: "picket", rows: ["baseline", "loss"], fuel: 200 }], doctrine: "picket" };
  assert.ok(FIXTURES.every(name => runFixture(bundle, "picket", name).doctrines[0].fuel < 50));
  role.program.doctrines[0].fuel = 50;
  assert.throws(() => lower(bundle), e => e.code === "PATTERN_LOWERING" &&
    e.issues[0].path.endsWith("doctrines.picket.fuel") && e.issues[0].bound === 50);
});

test("portable files round-trip privately with both variants, and editing/forking never changes old revisions", async t => {
  const base = await scratch(t), bundle = corners();
  const a = createLibrary(path.join(base, "a")), b = createLibrary(path.join(base, "b"));
  assert.deepEqual(await a.list(), { rows: [], count: 0, next: null });
  const saved = await a.save({ expectedRevision: 0, bundle });
  const exported = await a.export(saved.id, 1);
  const imported = await b.import(JSON.stringify(exported));
  assert.notEqual(imported.id, saved.id);
  assert.deepEqual((await b.get(imported.id, 1)).bundle, bundle);
  const updated = { ...bundle, title: "Other posture" };
  const candidates = await Promise.allSettled([
    a.save({ id: saved.id, expectedRevision: 1, bundle: updated }),
    createLibrary(path.join(base, "a")).save({ id: saved.id, expectedRevision: 1, bundle }),
  ]);
  assert.equal(candidates[0].value.revision, 2);
  assert.equal(candidates[1].reason.code, "PATTERN_CONFLICT");
  assert.deepEqual((await a.get(saved.id, 1)).bundle, bundle);
  assert.deepEqual((await a.get(saved.id, 2)).bundle, updated);
  assert.equal((await a.fork(saved.id, 1)).title, bundle.title);
  assert.equal((await a.list({ limit: 1 })).count, 2);
  await assert.rejects(b.get(saved.id, 1), diagnostic("PATTERN_NOT_FOUND"));
});

test("quota and an interrupted index write preserve the previous accepted revision", async t => {
  const base = await scratch(t), bundle = corners();
  const quota = Buffer.byteLength(JSON.stringify(bundle)) + 1024;
  const a = createLibrary(path.join(base, "quota"), { quotaBytes: quota });
  const first = await a.save({ expectedRevision: 0, bundle });
  await assert.rejects(a.save({ id: first.id, expectedRevision: 1, bundle }), diagnostic("PATTERN_QUOTA"));
  assert.equal((await a.list()).rows[0].revision, 1);

  let fault = false;
  const b = createLibrary(path.join(base, "disk"), { write: async (name, value, options) => {
    if (fault && path.basename(name) === "index.json") throw Object.assign(new Error("/private/tmp"), { code: "ENOSPC" });
    await atomicJSON(name, value, options);
  } });
  const saved = await b.save({ expectedRevision: 0, bundle });
  fault = true;
  await assert.rejects(b.save({ id: saved.id, expectedRevision: 1, bundle: { ...bundle, title: "Failed" } }),
    diagnostic("PATTERN_STORAGE"));
  assert.deepEqual((await b.get(saved.id, 1)).bundle, bundle);
  assert.equal((await b.list()).rows[0].revision, 1);
  fault = false;
  assert.equal((await b.save({ id: saved.id, expectedRevision: 1, bundle })).revision, 2);
  fault = true;
  await assert.rejects(b.reclaim({ id: saved.id, expectedRevision: 2, scope: "revision", revision: 1 }),
    diagnostic("PATTERN_STORAGE"));
  assert.deepEqual((await b.get(saved.id, 1)).bundle, bundle);
});

test("reclamation frees quota without deleting exported or referenced revisions or renumbering history", async t => {
  const base = await scratch(t), bundle = corners(), revisionBytes = Buffer.byteLength(JSON.stringify(bundle));
  const a = createLibrary(base, { quotaBytes: 2 * revisionBytes + 1024 });
  const { id } = await a.save({ expectedRevision: 0, bundle });
  const data = path.join(base, "patterns");
  const archive = await a.get(id, 1);
  await a.save({ id, expectedRevision: 1, bundle: { ...bundle, title: "Next" } });
  await assert.rejects(a.save({ id, expectedRevision: 2, bundle }), diagnostic("PATTERN_QUOTA"));
  const old = { id, expectedRevision: 2, scope: "revision", revision: 1 };
  await assert.rejects(a.reclaim({ ...old, expectedRevision: 1 }), diagnostic("PATTERN_CONFLICT"));
  await assert.rejects(a.reclaim({ ...old, revision: 2 }), diagnostic("PATTERN_CONFLICT"));
  assert.deepEqual(await a.reclaim(old), { id, scope: "revision", revision: 1, removed: 1, reclaimedBytes: revisionBytes });
  await assert.rejects(fs.access(path.join(data, `${id}.1.json`)), { code: "ENOENT" });
  await assert.rejects(a.get(id, 1), diagnostic("PATTERN_NOT_FOUND"));
  assert.equal((await a.get(id, 2)).bundle.title, "Next");
  assert.equal((await a.save({ id, expectedRevision: 2, bundle })).revision, 3);
  assert.equal((await a.reclaim({ id, expectedRevision: 3, scope: "pattern" })).removed, 2);
  assert.equal((await a.list()).count, 0);
  const copy = await a.import(archive.bundle);
  assert.notEqual(copy.id, id);
  assert.deepEqual((await a.get(copy.id, 1)).bundle, bundle);
  await a.save({ id: copy.id, expectedRevision: 1, bundle });
  const [exported] = await Promise.all([
    a.export(copy.id, 1),
    assert.rejects(a.reclaim({ id: copy.id, expectedRevision: 2, scope: "revision", revision: 1 }), diagnostic("PATTERN_PROTECTED")),
  ]);
  assert.deepEqual(exported, bundle);
  await assert.rejects(a.reclaim({ id: copy.id, expectedRevision: 2, scope: "pattern" }), diagnostic("PATTERN_PROTECTED"));
  const refs = createLibrary(path.join(base, "refs"));
  const ref = await refs.save({ expectedRevision: 0, bundle });
  await refs.save({ id: ref.id, expectedRevision: 1, bundle });
  assert.deepEqual(await refs.reference(ref.id, 1), bundle);
  for (const scope of [{ scope: "revision", revision: 1 }, { scope: "pattern" }])
    await assert.rejects(refs.reclaim({ id: ref.id, expectedRevision: 2, ...scope }), diagnostic("PATTERN_PROTECTED"));
});

test("export returns immutable stored bytes without readmission and fails closed on corruption", async t => {
  const base = await scratch(t), bundle = corners();
  const lib = createLibrary(base);
  const { id } = await lib.save({ expectedRevision: 0, bundle });
  const file = path.join(base, "patterns", `${id}.1.json`), indexFile = path.join(base, "patterns", "index.json");
  // Simulate an intact revision originally accepted by a different admission policy.
  const exactBytes = Buffer.from(JSON.stringify({ ...bundle, format: "cbeams.pattern/0" }));
  await fs.writeFile(file, exactBytes);
  const index = JSON.parse(await fs.readFile(indexFile, "utf8"));
  index.entries[id].revisions[1].sha256 = createHash("sha256").update(exactBytes).digest("hex");
  await atomicJSON(indexFile, index, { compact: true });
  assert.deepEqual(await lib.exportBytes(id, 1), exactBytes);
  assert.equal((await lib.export(id, 1)).format, "cbeams.pattern/0");
  await assert.rejects(lib.fork(id, 1), diagnostic("PATTERN_INVALID"));
  const corrupted = Buffer.from(exactBytes);
  corrupted[corrupted.indexOf("Four")] = 65;
  await fs.writeFile(file, corrupted);
  await assert.rejects(lib.export(id, 1), diagnostic("PATTERN_STORAGE"));
});

test("the largest admitted bundle exports as exact portable bytes and raw reimport succeeds", async t => {
  const base = await scratch(t), bundle = corners();
  bundle.roles[1].program = {};
  const partRole = key => ({ key, part: { kind: "role", role: "picket" }, required: false, link: { verbs: [] } });
  const members = Array.from({ length: 10 }, (_, i) => partRole(`member-${i}`));
  const slots = members.map(({ key: member }, i) => ({ member, forwardKm: 100 + i, lateralKm: 0 }));
  const children = Array.from({ length: 8 }, (_, i) => node(`child-${i}`, "picket", members,
    Array.from({ length: 8 }, (_, j) => formation(`format-${j}`, slots))));
  const rootMembers = children.map(({ key }) => ({ key, part: { kind: "node", node: key }, required: false, link: { verbs: [] } }));
  bundle.nodes = [node("screen", "carrier", rootMembers,
    children.map(({ key }) => formation(key, [{ member: key, forwardKm: 1, lateralKm: 0 }]))), ...children];
  const labels = bundle.nodes.flatMap(n => n.formations);
  let room = Schema.MAX_BYTES - Buffer.byteLength(JSON.stringify(bundle));
  for (const entry of labels) {
    const fill = Math.min(60 - entry.label.length, Math.floor(room / 4));
    entry.label += "🛰".repeat(fill);
    room -= fill * 4;
  }
  bundle.title += "x".repeat(room);
  const a = createLibrary(path.join(base, "a")), b = createLibrary(path.join(base, "b"));
  const { id } = await a.save({ expectedRevision: 0, bundle });
  const raw = await a.exportBytes(id, 1);
  assert.equal(raw.length, Schema.MAX_BYTES);
  assert.equal(raw.toString(), JSON.stringify(bundle));
  assert.equal((await b.import(raw.toString())).title, bundle.title);
});

async function ready(compiler, scope, jobId) {
  for (let i = 0; i < 100; i++) {
    const job = compiler.review(scope, jobId);
    if (job.status !== "compiling") return job;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.fail("Compiler did not finish its bounded test job.");
}
test("workshop jobs use synthetic authoring inputs and reject changed, superseded or foreign acceptance", async t => {
  const bundle = corners();
  let seen;
  const provider = fakeProvider((input, { signal }) => {
    seen = input;
    assert.ok(!signal.aborted);
    return { program: {} };
  });
  const compile = createCompiler({ provider });
  t.after(() => compile.close());
  const base = draft(bundle);
  const j = compile.compile("a", { ...base, intent: "Keep deterministic station", allowedWrites: Schema.WRITE_FIELDS });
  const result = await ready(compile, "a", j.jobId);
  assert.equal(result.status, "ready");
  assert.deepEqual(seen.fixtures.map(f => f.name), FIXTURES);
  assert.equal(seen.role.key, "picket");
  assert.equal(seen.contacts ?? seen.observation ?? seen.matchId, undefined);
  const accept = { ...base, jobId: j.jobId, resultRevision: result.resultRevision };
  assert.throws(() => compile.accept("b", accept), diagnostic("PATTERN_STALE_JOB"));
  assert.throws(() => compile.accept("a", { ...accept, bundle: { ...bundle, title: "Edited" } }), diagnostic("PATTERN_STALE_JOB"));
  assert.deepEqual(compile.accept("a", accept).bundle.roles[1].program, {});
  const manual = compile.reviewDraft("a", draft(bundle, 2));
  assert.equal(manual.status, "ready");
  assert.throws(() => compile.accept("a", accept), diagnostic("PATTERN_STALE_JOB"));
  assert.equal(compile.review("a", manual.jobId, "loss").fixture.responses[0].id, "damage");
});

test("compile refusal, authority failures and timeouts cannot replace an accepted library revision", async t => {
  const base = await scratch(t), bundle = corners(), a = createLibrary(base);
  const saved = await a.save({ expectedRevision: 0, bundle });
  const compile = createCompiler({ timeoutMs: 30, provider: fakeProvider((input, { signal }) =>
    input.intent === "hang" ? new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))) :
      { program: {} }) });
  t.after(() => compile.close());
  const author = draft(bundle);
  assert.throws(() => compile.compile("a", { ...author, intent: "Fire at a certain missile", allowedWrites: [] }),
    e => e.code === "PATTERN_UNSUPPORTED" && e.issues[0].bound === "assignedBandCue");
  const j = compile.compile("a", { ...author, intent: "Test a change", allowedWrites: [] });
  assert.equal((await ready(compile, "a", j.jobId)).error.code, "PATTERN_AUTHORITY");
  const timeout = compile.compile("a", { ...author, intent: "hang", allowedWrites: [] });
  assert.equal((await ready(compile, "a", timeout.jobId)).error.code, "PATTERN_COMPILE_TIMEOUT");
  assert.equal((await a.list()).rows[0].revision, 1);
  assert.deepEqual((await a.get(saved.id, 1)).bundle, bundle);
});

test("workshop cancels only its own job and labels provider failures without raw errors", async t => {
  const author = draft(corners());
  const compile = createCompiler({ provider: fakeProvider((input, { signal }) => {
    assert.equal(input.role.authoring, undefined);
    if (input.intent === "hang") return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    throw Object.assign(new Error("Cannot find module; require stack: private/project"), { code: "MODULE_NOT_FOUND" });
  }) });
  t.after(() => compile.close());
  author.bundle.roles.find(role => role.key === author.roleKey).authoring = { intent: "Saved words", allowedWrites: [] };
  const start = (intent, draftRevision) => compile.compile("a", { ...author, draftRevision, intent, allowedWrites: [] });
  const job = start("hang", 1);
  assert.throws(() => compile.cancel("b", job.jobId), diagnostic("PATTERN_STALE_JOB"));
  compile.cancel("a", job.jobId);
  assert.equal((await ready(compile, "a", job.jobId)).error.code, "PATTERN_COMPILE_CANCELLED");
  const missing = await ready(compile, "a", start("retry", 2).jobId);
  assert.match(missing.error.issues[0].repair, /compiler dependency is missing/);
  assert.doesNotMatch(JSON.stringify(missing), /require stack|private\/project/);
});

test("effect permission includes implicit band resets but not derived concealment targeting", async t => {
  const bundle = corners();
  let program = structuredClone(bundle.roles[1].program);
  const compile = createCompiler({ provider: fakeProvider(() => ({ program })) });
  t.after(() => compile.close());
  const run = async allowedWrites => ready(compile, "a", compile.compile("a", {
    ...draft(bundle), intent: "Change deception posture", allowedWrites,
  }).jobId);
  program.systems.push({ system: "deceiver", effect: "jam" });
  const effect = ["deceiver.effect"], bands = ["deceiver.concealBands", "deceiver.projectBands"];
  assert.equal((await run(effect)).status, "ready");
  program.systems.at(-1).effect = "conceal";
  assert.equal((await run(effect)).error.issues[0].actual, "deceiver.signalTargetId");
  assert.equal((await run([...effect, "deceiver.signalTargetId"])).status, "ready");
  Object.assign(program.systems.at(-1), { concealBands: ["drive"], projectBands: [] });
  const denied = await run(effect);
  assert.equal(denied.error.code, "PATTERN_AUTHORITY");
  assert.equal(denied.error.issues[0].actual, "deceiver.concealBands");
  assert.equal((await run([...effect, ...bands])).error.issues[0].actual,
    "deceiver.signalTargetId");
  assert.equal((await run([...effect, ...bands, "deceiver.signalTargetId"])).status, "ready");
  program = structuredClone(bundle.roles[1].program);
  program.rows[0].writes[0].aim = { kind: "fixed", angleRad: 0 };
  assert.equal((await run(["sensor.aim"])).error.issues[0].actual, "sensor.width");
});

test("a saturated provider lane cancels its predecessor, coalesces, and waits for real drain", async t => {
  const bundle = corners(), calls = [];
  let release, providerSignal;
  const entered = Promise.withResolvers();
  const compile = createCompiler({ concurrency: 1, provider: fakeProvider(({ intent }, { signal }) => {
    calls.push(intent);
    if (intent !== "first") return { program: {} };
    providerSignal = signal;
    return new Promise(resolve => { release = resolve; entered.resolve(); });
  }) });
  t.after(() => { release?.({ program: {} }); return compile.close(); });
  const run = (draftRevision, intent, draftId = "test-draft") =>
    compile.compile("a", { ...draft(bundle, draftRevision), draftId, intent, allowedWrites: Schema.WRITE_FIELDS });
  const first = run(1, "first");
  await entered.promise;
  assert.throws(() => run(1, "other draft", "other"), diagnostic("PATTERN_COMPILE_CAPACITY"));
  const second = run(2, "second"), third = run(3, "third");
  assert.equal(providerSignal.aborted, true);
  assert.deepEqual(calls, ["first"]);
  assert.equal(compile.review("a", third.jobId).status, "compiling");
  for (const prior of [first, second])
    assert.throws(() => compile.review("a", prior.jobId), diagnostic("PATTERN_STALE_JOB"));
  release({ program: {} });
  assert.equal((await ready(compile, "a", third.jobId)).status, "ready");
  assert.deepEqual(calls, ["first", "third"]);
});

test("profile capabilities cannot cross symlinked storage or match log ancestors", async t => {
  const base = await scratch(t), real = path.resolve(base, "real"), alias = path.join(base, "alias");
  await fs.mkdir(real, { mode: 0o700 });
  await fs.symlink(real, alias, process.platform === "win32" ? "junction" : "dir");
  const profile = (directory, token) => ({ directory, workshopCapability: token.repeat(32) });
  const owner = profile(path.join(real, "owner"), "a");
  assert.throws(() => createWorkshop({ profiles: [owner, profile(path.join(alias, "owner"), "b")] }), /distinct private profile/);
  const caseAlias = path.join(real, "OWNER");
  if (await fs.stat(caseAlias).catch(e => { if (e.code !== "ENOENT") throw e; }))
    assert.throws(() => createWorkshop({ profiles: [owner, profile(caseAlias, "b")] }), /distinct private profile/);
  assert.throws(() => createWorkshop({ profiles: [owner], logDir: path.join(alias, "owner", "patterns", "logs") }), /overlap/);
  assert.throws(() => createWorkshop({ profiles: [profile(path.join(alias, "logs", "owner"), "c")],
    logDir: path.join(real, "logs") }), /overlap/);
});

test("localhost workshop routes isolate profiles, require write capability, and bound bytes before parsing", async t => {
  const base = await scratch(t), a = "a".repeat(32), b = "b".repeat(32), readA = "r".repeat(32);
  const server = createGameServer({ logDir: path.join(base, "logs"), patterns: { provider: fakeProvider({ program: {} }), profiles: [
    { directory: path.join(base, "a"), workshopCapability: a, readCapability: readA },
    { directory: path.join(base, "b"), workshopCapability: b },
  ] } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/patterns`;
  const req = async (route = "", token, payload, headers = {}) => {
    const r = await fetch(url + route, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(payload === undefined ? {} : { method: "POST", body: typeof payload === "string" ? payload : JSON.stringify(payload) }) });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await req()).status, 403);
  assert.equal((await req("", a, undefined, { origin: "https://foreign.test" })).status, 403);
  const bundle = corners();
  assert.equal((await req("/save", readA, { expectedRevision: 0, bundle })).status, 403);
  const save = await req("/save", a, { expectedRevision: 0, bundle });
  assert.equal(save.status, 201);
  const id = save.body.id, detail = `?id=${id}&revision=1`;
  assert.equal((await req("/get" + detail, b)).status, 404);
  assert.deepEqual((await req("/get" + detail, readA)).body.bundle, bundle);
  const rawExport = await req("/export" + detail, readA);
  assert.deepEqual(rawExport.body, bundle);
  const imported = await req("/import", b, rawExport.body);
  assert.equal(imported.status, 201);
  assert.notEqual(imported.body.id, id);
  const bad = await req("/import", b, "a".repeat(Schema.MAX_BYTES + 1));
  assert.equal(bad.status, 413);
  assert.equal(bad.body.code, "PATTERN_SIZE");
  const reviewed = await req("/review", a, draft(bundle));
  assert.equal(reviewed.body.status, "ready");
  const { jobId, resultRevision } = reviewed.body;
  assert.equal((await req(`/review?jobId=${jobId}`, b)).status, 409);
  assert.equal((await req("/accept", a, { ...draft(bundle), jobId, resultRevision })).body.status, "accepted");
  assert.equal((await req("", a)).body.rows[0].revision, 1);
  const unsupported = { ...draft(bundle, 2), intent: "Engage only a certain missile.", allowedWrites: Schema.WRITE_FIELDS };
  const ordinaryRejection = await req("/compile", a, unsupported);
  assert.equal(ordinaryRejection.status, 400);
  assert.equal(ordinaryRejection.body.code, "PATTERN_UNSUPPORTED");
  assert.deepEqual(await req("/compile", a, unsupported, { prefer: "cbeams-outcome" }),
    { status: 200, body: { ok: false, ...ordinaryRejection.body } });
  const compile = await req("/compile", a, { ...draft(bundle, 2), intent: "Remove the old policy", allowedWrites: Schema.WRITE_FIELDS });
  assert.equal(compile.status, 202);
  const compiled = await req(`/review?jobId=${compile.body.jobId}`, a);
  assert.equal(compiled.body.status, "ready");
  assert.deepEqual(compiled.body.program, {});
  assert.equal((await req(`/review?jobId=${jobId}`, a)).body.code, "PATTERN_STALE_JOB");
  const reclaim = { id, expectedRevision: 1, scope: "pattern" };
  assert.equal((await req("/reclaim", readA, reclaim)).status, 403);
  assert.equal((await req("/reclaim", b, reclaim)).status, 404);
  assert.equal((await req("/reclaim", a, reclaim)).body.code, "PATTERN_PROTECTED");
  assert.equal((await req("/get" + detail, a)).status, 200);
  assert.deepEqual((await req(`/get?id=${imported.body.id}&revision=1`, b)).body.bundle, bundle);
});
