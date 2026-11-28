"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), P = require("../play-state.js");
const O = require("../officer-policy.cjs"), Commands = require("../play-commands.js");
const Registry = require("../order-tool-registry.cjs"), { ResultStore, toolError } = require("../officer-context.cjs");
function packet() {
  const world = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  return { ...C.observation(world, S, world.ships[0]), actions: [], events: [], hpLoss: 0 };
}
test("registered captain orbit actions expose arrivalAngle within delegated authority", async () => {
  const p = packet();
  p.standingOrders = { ...p.standingOrders, authority: { flightModes: ["orbit"], systems: ["shield"], amendOrders: true } };
  const { tools } = O.toolsFor(p, { tools: {} });
  const action = { action: "orbit", bodyId: "moon-1", hold: "station", altitude: 80, arrivalAngle: 1 };
  tools.stage_actions.validate({ changes: [action] });
  assert.throws(() => tools.stage_actions.validate({ changes: [{ ...action, arriveAngle: 1 }] }), e =>
    e.issues[0].path === "input.changes[0].arriveAngle");
  assert.match(Commands.ballisticAim.description, /Own hulls in layer 0 only/);
});
test("unknown-field floods keep bounded diagnostics without guessing a correction", () => {
  const { edit_actions: tool } = Registry.planning();
  const input = { snapshotId: "now", draftId: "draft",
    changes: [{ hulls: ["a-1"], actions: [{ action: "hold" }] }],
    ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`unknown${i}`, true])) };
  let failure;
  try { tool.validate(input); } catch (error) { failure = error; }
  const store = new ResultStore(), result = store.publishError(toolError(failure));
  assert.equal(result.compacted, undefined);
  assert.equal(result.issueCount, 24);
  assert.equal(result.issues.length, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.equal(result.correctiveCall, undefined, "do not guess repairs for unrelated unknown fields");
  assert.equal(store.readResult(result.diagnostics.arguments).total, 24);
  assert.equal(input.unknown0, true);
});
test("rules sections stay under three KiB and preserve every nested field and decimal", () => {
  const Rules = require("../agent-rules-pages.cjs"), view = P.commander({ phase: "planning", rules: { version: 20 }, own: [], bodies: [] });
  for (const topic of ["officers", "tactics", "combat"]) {
    const full = P.rules(view, topic), sections = Rules.sections(full);
    function read(subtopic, path = []) {
      let out, cursor = 0;
      do {
        const result = Rules.read(full, { topic, subtopic, path, cursor });
        assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 3072, `${topic}/${subtopic}`);
        if (typeof result.text === "string") out = (out || "") + result.text;
        else if (!result.data.kind) return result.data.value;
        else {
          out ||= result.data.kind === "array" ? [] : {};
          for (const item of result.data.items) out[item.key] = item.expand ? read(subtopic, item.path) : item.value;
        }
        cursor = result.next?.arguments.cursor;
      } while (cursor !== undefined);
      return out;
    }
    for (const [section, value] of Object.entries(sections)) assert.deepEqual(read(section), value, `${topic}/${section}`);
    const reconstructed = Object.entries(sections).filter(([key]) => !Object.hasOwn(full, key)).map(([, value]) => value).join(" ");
    for (const sentence of full.text.split(/(?<=[.!?])\s+/)) assert.ok(reconstructed.includes(sentence), sentence);
  }
});
test("exact module grouping preserves IDs, damaged/pristine resources, nested programs and row order", () => {
  const Format = require("../agent-surface-format.cjs");
  const rows = [
    { id: "drive-1", hp: 18, maxHp: 18, type: "drive", mass: 1, mission: { mode: "coast", power: 0 } },
    { id: "drive-2", hp: 18, maxHp: 18, type: "drive", mass: 1, mission: { mode: "coast", power: 0 } },
    { id: "shield", hp: 10, maxHp: 35, type: "shield", mass: 1, charge: 12.3456789 },
    { id: "drive-3", hp: 18, maxHp: 18, type: "drive", mass: 1, mission: { mode: "coast", power: 0 } },
  ];
  const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k,
    a[k] && b[k] && typeof a[k] === "object" && typeof b[k] === "object" && !Array.isArray(a[k]) ?
      merge(a[k], b[k]) : Object.hasOwn(b, k) ? b[k] : a[k]]));
  const expand = grouped => Array.isArray(grouped) ? grouped : grouped.groups.flatMap(group => group.ids.map(id => {
    const row = { [grouped.identity]: id, ...merge(grouped.constants, group.values) };
    for (const [key, source] of Object.entries(grouped.derive || {})) row[key] = row[source];
    return row;
  }));
  assert.deepEqual(expand(Format.groupedRows(rows)), rows);
  assert.deepEqual(expand(Format.groupedRows(rows.slice(0, 2))), rows.slice(0, 2));
  const many = Array.from({ length: 10 }, (_, i) => ({ ...rows[0], id: `drive-${i}` }));
  const grouped = Format.groupedRows(many);
  assert.equal(grouped.format, "exact-row-groups/1");
  assert.deepEqual(Format.expandRows(grouped), many);
  const program = { sensor: { mode: "fixed", heading: 1.23456789, width: .3, active: false },
    shield: { strategy: "steady", enabled: true, heading: 1.1, width: 1.2 } };
  const original = { kind: "orders", facet: "summary",
    data: { systems: program, authored: { systems: program }, effective: { systems: program } } };
  const delivered = Format.project("inspect", original);
  assert.ok(delivered.sharedPrograms);
  assert.deepEqual(Format.expand(delivered), original);
  const editable = { input: { phase: "deployment", plan: { ships: [{ systems: program }, { systems: program }] } } };
  assert.deepEqual(Format.project("read_draft", editable), editable);
  const geometry = [{ id: "star", x: 1.23456789, nullable: null }, { id: "moon", x: -9.87654321, parentId: "planet" }];
  const table = Format.table(geometry);
  const restored = table.rows.map((row, i) => Object.fromEntries(table.columns.flatMap((k, j) =>
    table.absent?.find(([index]) => index === i)?.[1].includes(j) ? [] : [[k, row[j]]])));
  assert.deepEqual(restored, geometry);
  assert.doesNotThrow(() => Format.project("preview_draft", {
    decisionRoutes: [{ shipId: "a-1", status: "continuous" }],
    coordination: { details: { tool: "inspect_preview", facet: "coordination" } },
  }));
});
test("turn tasks and captain wakes include compact own kinematics, hardware, cargo and actual rules", () => {
  const p = packet();
  p.own.cargoModules = p.own.inventory.filter(m => m.type === "capture").map(m => m.id);
  const commander = P.commander({ phase: "planning", turn: 1, time: p.time, rules: p.public.rules,
    own: [p.own], bodies: p.bodies, contacts: [] });
  const brief = P.decisionTurnBrief(commander), table = brief.decisionBrief.tasks;
  assert.equal(brief.rulesVersion, p.public.rules.version);
  for (const key of ["posKm", "velKmS", "hp", "cargo", "layer"]) assert.ok(table.columns.includes(key));
  assert.deepEqual(table, P.decisionSituation(commander).ownHulls);
  const state = P.briefing(P.captain(p)).state;
  assert.equal(state.own.cargo.loaded, p.own.cargoModules.length);
  assert.ok(state.own.hardware.some(m => m.type === "drive"));
  assert.ok(state.contactHistory);
  const aid = require("../officer-decision-aid.cjs");
  assert.equal(aid.briefing({ state }, aid.build(p, [])).decisionAid.own, undefined);
  const many = Array.from({ length: 20 }, (_, i) => ({ ...p.own, id: `own-${i}` }));
  many[19] = { ...many[19], flightProgress: { failure: { code: "GOAL_TIMEOUT" } } };
  const crowded = P.commander({ phase: "planning", rules: p.public.rules, own: many, bodies: p.bodies, contacts: [] });
  const bounded = P.decisionTurnBrief(crowded).decisionBrief.tasks;
  assert.equal(bounded.total, 20); assert.equal(bounded.omitted, 8);
  assert.ok(bounded.rows.some(row => row[0] === "own-19"));
  assert.equal(bounded.inspect.arguments.kind, "ship");
});
