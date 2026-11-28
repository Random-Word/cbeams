"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), crypto = require("node:crypto"), zlib = require("node:zlib");
const MapTool = require("../commander-map.cjs"), Play = require("../play-state.js"), S = require("../system-model.js");
const Player = require("../system-acp-player.cjs"), Officer = require("../officer-policy.cjs");
const { serveTools } = require("../officer-acp.cjs"), { nativeToolResult } = require("../officer-sdk.cjs");
const { ResultStore } = require("../officer-context.cjs"), { atomicJSON } = require("../durable-store.cjs");
const clone = v => JSON.parse(JSON.stringify(v));
function observation() {
  return { matchId: "11111111-1111-4111-8111-111111111111", side: "a", phase: "planning", time: 900, turn: 2,
    rules: { outerRadius: 8000000 }, publicRelicSites: [{ bodyId: "planet-1", knowledge: "public-starting-site" }],
    bodies: [{ id: "star", kind: "star", x: 0, y: 0, radius: 100 },
      { id: "planet-1", name: "EMBER", kind: "planet", x: 10000, y: 2000, radius: 400 }],
    gateways: [{ id: "gate-1", x: 4000, y: 3000, layer: 0, toLayer: 1 },
      { id: "gate-1", x: 1000, y: 750, layer: 1, toLayer: 0 }],
    own: [{ id: "a-1", name: "Harvester", x: 6000, y: 4000, vx: 1, vy: -2, layer: 0, alive: true, acceleration: .33,
      flight: { mode: "coast", startedAt: 0 }, systems: { sensor: { width: 1, heading: .5, active: true } },
      effectiveSensors: [{ id: "group-1", moduleIds: ["sensor-1"], width: 1, heading: .5, active: true }],
      inventory: [{ id: "sensor-1", type: "sensor", hp: 10 }] },
    { id: "a-2", x: 6020, y: 4000, vx: 1, vy: 0, layer: 0, alive: true, flight: { mode: "coast" } },
    { id: "a-3", x: 800, y: 500, vx: 10, vy: 0, layer: 1, alive: true }],
    contacts: [{ id: "delivered-1", kind: "track", x: 11000, y: 5000, vx: 50, vy: 0, layer: 0, epoch: 840,
      positionCovariance: [[40000, 0], [0, 10000]], deliveredAt: 850 },
    { id: "uncertain-1", kind: "track", x: 10000, y: 6000, layer: 0, epoch: 800, positionSigma: 1000 },
    { id: "bearing-1", kind: "bearing", receiverX: 3000, receiverY: 4000, bearing: .2, bearingSigma: .03, layer: 0, epoch: 700 },
    { id: "other-layer", kind: "track", x: 900, y: 200, layer: 1, epoch: 810 }],
    relic: {} };
}
function scene(o = observation(), args, options) { return MapTool.buildScene(Play.commander(o), args, options); }
test("G20 map aliases resolve to current receiver evidence with snapshot binding and no image rerender", async () => {
  const o = observation(); o.contacts[0].ownerId = "a-1";
  let view = Play.commander(o);
  const tool = MapTool.createTool({ readView: async () => view, readDraft: () => null, readSealed: async () => null });
  const result = await tool.call({ lookup: { alias: "T1", snapshotId: Play.snapshot(view) } });
  assert.equal(result.contactId, "delivered-1"); assert.equal(result.receiverId, "a-1");
  assert.equal(result.rows[0].evidence.ageSeconds, 60); assert.deepEqual(await tool.binary(result), []);
  o.time++; view = Play.commander(o);
  await assert.rejects(tool.call({ lookup: { alias: "T1", snapshotId: result.snapshotId } }), /different observation snapshot/);
  await assert.rejects(tool.call({ lookup: { alias: "T9000", snapshotId: Play.snapshot(view) } }), /No delivered contact/);
  const map = await tool.call({});
  assert.equal(map.routeAssessment.publicGravityAndGuidance, false);
  assert.match(map.routeAssessment.recovery, /full|authored strike horizon/);
  assert.match(map.routeAssessment.recovery, /stage with a waypoint\/orbit/);
});
function pngPixels(png) {
  let offset = 8; const compressed = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset), type = png.subarray(offset + 4, offset + 8).toString();
    if (type === "IDAT") compressed.push(png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  return zlib.inflateSync(Buffer.concat(compressed));
}
test("an undelivered enemy in a real world cannot affect any map scene or PNG pixel", () => {
  const world = S.create(73129);
  S.deploy(world, "a", S.observe(world, "a").plan); S.deploy(world, "b", S.observe(world, "b").plan);
  const before = S.observe(world, "a"), graph = scene(before, { layer: 2 });
  const enemy = world.ships.find(s => s.side === "b");
  enemy.x += 123456; enemy.y -= 54321; enemy.name = "SECRET-HULL";
  const after = S.observe(world, "a");
  after.hiddenWorld = { ships: world.ships, relics: world.relics };
  after.undelivered = [{ id: "secret-track", x: 100, y: 200, layer: 2 }];
  assert.deepEqual(scene(after, { layer: 2 }), graph);
  assert.deepEqual(MapTool.render(scene(after, { layer: 2 })).png, MapTool.render(graph).png);
  assert.doesNotMatch(JSON.stringify(graph), /SECRET-HULL|secret-track|"id":"b-/);
});
test("public starting sites never acquire hidden occupancy or an enemy carrier ID", () => {
  const a = observation(), b = clone(a);
  b.hidden = { sites: [{ bodyId: "planet-1", empty: true, carrierId: "enemy-7" }] };
  b.relic.secretCargo = { carrierId: "enemy-7", x: 9999, y: 8888 };
  assert.deepEqual(scene(a), scene(b));
  assert.match(scene(a).features.find(f => f.site).site.knowledge, /occupancy unknown/);
});
test("legend and actual shared gateway glyphs cannot be mistaken for own/enemy/unknown hulls", () => {
  const s = scene();
  const gate = s.features.find(f => f.kind === "gateway"), own = s.features.find(f => f.kind === "own");
  assert.equal(gate.glyph, "gateway-up"); assert.equal(own.glyph, "filled-arrow");
  assert.equal(new Set(Object.values(MapTool.glyphs)).size, Object.keys(MapTool.glyphs).length);
  assert.ok(s.legend.some(([kind, label]) => kind === "gateway" && /NOT SHIP/.test(label)));
  assert.deepEqual(MapTool.render(s).clusters[0], ["a-1", "a-2"]);
});
test("layer and spatial focus select local coordinates without projecting other layers or inventing bearing range", () => {
  const layer = scene(observation(), { layer: 1, focus: { id: "a-3", radiusKm: 100 } });
  assert.deepEqual(layer.bounds, { minX: 700, maxX: 900, minY: 400, maxY: 600 });
  assert.ok(layer.features.every(f => f.layer === 1)); assert.ok(!layer.features.some(f => f.kind === "body"));
  const bearing = scene(observation(), { focus: { id: "bearing-1", radiusKm: 300 } });
  assert.deepEqual(bearing.bounds, { minX: 2700, maxX: 3300, minY: 3700, maxY: 4300 });
  const row = bearing.features.find(f => f.id === "bearing-1");
  assert.equal(row.range, null); assert.equal(row.x, 3000); assert.equal(row.age, 200);
  assert.throws(() => scene(observation(), { focus: { id: "other-layer" } }), { code: "INVALID_COMMAND" });
  assert.throws(() => scene(observation(), { focus: { id: "secret-hull" } }), { code: "INVALID_COMMAND" });
  assert.throws(() => scene(observation(), { focus: { center: { x: 0, y: 0 }, radiusKm: 0 } }), { code: "INVALID_COMMAND" });
  assert.deepEqual(scene(observation(), { focus: { center: { x: -10, y: 20 }, radiusKm: 5 } }).bounds,
    { minX: -15, maxX: -5, minY: 15, maxY: 25 });
  assert.throws(() => scene(observation(), { focus: { bbox: { minX: 1, maxX: 0, minY: 0, maxY: 5 } } }), { code: "INVALID_COMMAND" });
});
test("contacts retain evidence epoch/covariance instead of rendering a precise invented current pose", () => {
  const s = scene(), c = s.features.find(f => f.id === "delivered-1");
  assert.equal(c.x, 11000); assert.equal(c.epoch, 840); assert.equal(c.age, 60);
  assert.deepEqual(c.uncertainty, { major: 200, minor: 100, angle: 0, model: "reported-1-sigma-covariance" });
  assert.equal(c.glyph, "open-diamond");
  assert.equal(s.features.find(f => f.id === "uncertain-1").glyph, "open-diamond");
  const o = observation();
  assert.equal(scene(o).features.find(f => f.id === "bearing-1").glyph, "ray-wedge");
  assert.equal(s.features.find(f => f.id === "bearing-1").glyph, "ray-wedge");
  o.contacts.push({ ...o.contacts[0], x: 12000 });
  assert.deepEqual(scene(o).features.filter(f => f.id === "delivered-1").map(f => f.x), [11000, 12000],
    "distinct delivered hypotheses sharing an ID do not borrow each other's pose");
});
test("CV state propagated to now keeps its original observation age on map and inspection", () => {
  const o = observation(), c = o.contacts[0];
  Object.assign(c, { epoch: o.time, stateEpoch: o.time, measurementEpoch: 100, deliveredAt: 899, receivedAt: 850 });
  const view = Play.commander(o), row = Play.inspect(view, { kind: "contact", id: c.id }).data[0];
  assert.equal(row.age, 800);
  assert.equal(row.measurementEpoch, 100);
  assert.equal(row.stateEpoch, 900);
  assert.equal(row.evidence.status, "last-observed");
  const map = scene(o, { focus: { id: c.id } }), feature = map.features.find(f => f.id === c.id);
  assert.equal(feature.age, 800);
  assert.equal(feature.epoch, 100);
  assert.equal(feature.stateEpoch, 900);
  assert.equal(feature.model, "constant-velocity-estimate");
  assert.equal(feature.x, c.x, "Keep the reported state pose, without back-projecting its covariance.");
  assert.equal(MapTool.render(map).contactKeys.find(k => k.id === c.id).ageSeconds, 800);
});
test("foreign receiver aliases cannot invalidate global, own, body or coordinate map focus", () => {
  const o = observation();
  o.contacts[0].ownerId = "a-1";
  o.own[1].receivedIntel = { contactAliases: { "delivered-1": "foreign-local" } };
  o.contacts.push({ ...o.contacts[0], id: "foreign-local", ownerId: "a-2", x: 12000 });
  for (const focus of [undefined, { id: "a-1" }, { id: "planet-1" },
    { center: { x: 6000, y: 4000 }, radiusKm: 100 }, { id: "delivered-1" }]) {
    const s = scene(o, { layer: 0, ...(focus ? { focus } : {}) });
    const visible = s.features.find(f => f.id === "delivered-1");
    if (visible) assert.equal(visible.x, 11000);
    else assert.ok(s.detail.culledCounts.contact > 0, "off-viewport evidence is culled, not reassociated");
  }
  const view = Play.commander(o);
  assert.equal(Play.inspect(view, { kind: "contact", id: "delivered-1" }).data[0].x, 11000);
  o.own[1].receivedIntel.contactAliases["retired-alias"] = "foreign-local";
  assert.equal(Play.inspect(Play.commander(o), { kind: "contact", id: "retired-alias" }).data[0].ownerId, "a-2");
});
test("G24 focused and global maps degrade above 4096 features, keeping own/draft/focus and exact alias lookup", async () => {
  const o = observation(); o.bodies = []; o.gateways = [];
  o.contacts = Array.from({ length: 6000 }, (_, i) => ({ ...o.contacts[0], id: `many-${i}`,
    x: i < 3000 ? 6000 + i % 30 : 2000000 + i, y: 4000 + i % 20, positionSigma: 1,
    positionCovariance: null }));
  const view = Play.commander(o), snapshotId = Play.snapshot(view);
  const draft = { id: "d", snapshotId, input: { command: { groups: [{ shipIds: ["a-1"],
    flight: { mode: "burn", heading: 0, power: 1, duration: 20 } }] } } };
  for (const focus of [undefined, { id: "many-100", radiusKm: 1000 }]) {
    const s = scene(o, focus ? { focus } : {}, { draft });
    assert.ok(s.features.length <= 4096);
    assert.ok(s.features.some(f => f.kind === "own" && f.id === "a-1"));
    assert.ok(s.features.some(f => f.kind === "path" && f.state === "draft"));
    assert.ok(s.detail.clusters > 0);
    assert.equal(s.detail.representedEstimates + (s.detail.culledCounts.contact || 0), 6000);
    assert.ok(s.notes.slice(0, 4).some(n => /CLUSTERS.*NOT HULL COUNTS/.test(n)));
    if (focus) {
      assert.equal(s.features.find(f => f.id === focus.id).alias, "T101");
      assert.equal(s.detail.culledCounts.contact, 3000);
    }
    const rendered = MapTool.render(s);
    assert.ok(rendered.png.length <= MapTool.MAX_PNG_BYTES);
    assert.ok(rendered.contactClusters.some(c => c.count > c.ids.length && c.omittedMemberKeys > 0));
  }
  const tool = MapTool.createTool({ readView: () => view, readDraft: () => draft });
  const lookup = await tool.call({ lookup: { alias: "T5001", snapshotId } });
  assert.equal(lookup.contactId, "many-5000", "culled aliases still inspect their original evidence");
  const result = await tool.call({ focus: { id: "a-1", radiusKm: 1000 } });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
});
test("viewport culling retains crossing offscreen rays, uncertainty and simplified draft segments without inventing joins", () => {
  const o = observation(); o.bodies = []; o.gateways = []; o.own = [o.own[0]];
  o.contacts = [{ ...o.contacts[0], id: "ellipse", x: 8500, y: 4000, positionCovariance: [[4000000, 0], [0, 4000000]] },
    { ...o.contacts[2], id: "crossing", receiverX: -100000, receiverY: 4000, bearing: 0, bearingSigma: 0 },
    { ...o.contacts[2], id: "away", receiverX: -100000, receiverY: 4000, bearing: Math.PI, bearingSigma: 0 }];
  const snapshotId = Play.snapshot(Play.commander(o)), draft = { id: "d", snapshotId, input: { command: { groups: [] } } };
  const points = Array.from({ length: 5001 }, (_, i) => ({ x: -10000 + i * 8, y: 4000, layer: 0 }));
  const preview = { snapshotId, draftId: "d", result: { paths: [{ id: "a-1", points: [...points,
    { x: 0, y: 0, layer: 1 }, { x: 6000, y: 4500, layer: 0 }, { x: 6500, y: 4500, layer: 0 }] }] } };
  const s = scene(o, { focus: { id: "a-1", radiusKm: 1000 } }, { draft, preview });
  assert.ok(s.features.some(f => f.id === "ellipse"));
  assert.ok(s.features.some(f => f.id === "crossing"));
  assert.ok(!s.features.some(f => f.id === "away"));
  const paths = s.features.filter(f => f.model === "stored-numerical-own-forecast");
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0].points, [points[0], points.at(-1)]);
  assert.equal(s.detail.simplifiedPathPoints, 4999);
  assert.equal(preview.result.paths[0].points.length, 5004, "stored forecast remains exact");
  assert.ok(MapTool.render(s).png.length <= MapTool.MAX_PNG_BYTES);
});
test("crowded bearing maps label representative rays and account for omitted shapes without inferring range", () => {
  const o = observation(); o.bodies = []; o.gateways = [];
  o.contacts = Array.from({ length: 6000 }, (_, i) => ({ ...o.contacts[2], id: `ray-${i}`,
    receiverX: 6000, receiverY: 4000, bearing: i * .001 }));
  const s = scene(o, { focus: { id: "ray-5000", radiusKm: 1000 } });
  assert.ok(s.features.length <= 4096);
  assert.equal(s.features.find(f => f.id === "ray-5000").alias, "B5001");
  assert.equal(s.detail.representedEstimates, 6000);
  assert.ok(s.detail.omittedRayShapes > 0);
  assert.ok(s.features.filter(f => f.kind === "bearing").every(f => f.range === null));
  const rendered = MapTool.render(s);
  assert.ok(rendered.labelledIds.some(id => id.startsWith("ray-")));
  assert.ok(rendered.png.length <= MapTool.MAX_PNG_BYTES);
});
test("crowded distinct labels publish a bounded caption and binary image with explicit omitted index counts", async () => {
  const o = observation();
  o.contacts = Array.from({ length: 400 }, (_, i) => ({ ...o.contacts[0], id: `separated-evidence-${i}`,
    x: -10000 + i % 20 * 2000, y: -10000 + Math.floor(i / 20) * 2000, positionCovariance: [[1, 0], [0, 1]] }));
  const tool = MapTool.createTool({ readView: () => Play.commander(o) });
  const result = await tool.call({ focus: { center: { x: 10000, y: 10000 }, radiusKm: 21000 } });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.ok(result.omittedIndices.contactClusters > 0);
  assert.ok(result.contactKeys.length > 0);
  assert.equal((await tool.binary(result))[0].type, "image");
});
test("own standing/draft/sealed paths load actual orders; stale drafts and unproved goal trajectories are not shown", () => {
  const o = observation(), view = Play.commander(o), draft = { id: "draft-1", snapshotId: Play.snapshot(view),
    input: { command: { groups: [{ shipIds: ["a-1"], flight: { mode: "burn", heading: 0, power: 1, duration: 100 } }] } } };
  const s = scene(o, { horizonSeconds: 100 }, { draft });
  const standing = s.features.find(f => f.kind === "path" && f.id === "a-1" && f.state === "standing");
  assert.equal(standing.points.at(-1).x, 6100, "indefinite coast ignores its old start epoch");
  const staged = s.features.find(f => f.kind === "path" && f.state === "draft");
  assert.equal(staged.points.at(-1).x, 7750);
  o.own[0].flight = { mode: "burn", heading: 0, power: 1, duration: 100, startedAt: 0 };
  const completedBurn = scene(o, { horizonSeconds: 100 }).features.find(f => f.kind === "path" && f.id === "a-1");
  assert.equal(completedBurn.points.at(-1).x, 6100, "a completed burn is now coasting, not a restarted old burn");
  o.own[0].flight = { mode: "coast", startedAt: 0 };
  draft.input.command.groups[0].flight = { mode: "orbit", bodyId: "planet-1" };
  const goal = scene(o, {}, { draft }).features.find(f => f.kind === "path" && f.state === "draft");
  assert.equal(goal.points.length, 1); assert.equal(goal.intent.length, 1);
  assert.match(goal.model, /stops-at-goal-gate/);
  draft.snapshotId = "old";
  assert.ok(!scene(o, {}, { draft }).features.some(f => f.state === "draft"));
  o.submitted = true;
  assert.equal(scene(o).features.find(f => f.kind === "own").state, "sealed");
  assert.ok(scene(o).notes.some(n => /SEALED PATH UNAVAILABLE/.test(n)));
  const sealedCommand = { turn: 2, command: { groups: [{ shipIds: ["a-1"],
    flight: { mode: "burn", heading: 0, power: 1, duration: 100 } }] } };
  const sealedPath = scene(o, { horizonSeconds: 100 }, { sealedCommand }).features.find(f => f.kind === "path" && f.id === "a-1");
  assert.equal(sealedPath.state, "sealed"); assert.equal(sealedPath.points.at(-1).x, 7750);
});
test("numerical preview requires exact current draft and explicit successful alternative; layer jumps never draw connecting segments", () => {
  const o = observation(), snapshotId = Play.snapshot(Play.commander(o)), draft = { id: "d", snapshotId, input: { command: { groups: [] } } };
  const preview = { snapshotId, draftId: "d", result: { alternatives: [{ name: "orbit", forecast: { paths: [{
    id: "a-1", points: [{ x: 6000, y: 4000, layer: 0 }, { x: 6001, y: 4000, layer: 0 },
      { x: 10, y: 10, layer: 1 }, { x: 10000, y: 10000, layer: 0 }, { x: 10001, y: 10000, layer: 0 }],
  }] } }] } };
  assert.throws(() => scene(o, { previewId: "p" }, { draft, preview }), { code: "INVALID_COMMAND" });
  const s = scene(o, { previewId: "p", alternative: "orbit" }, { draft, preview });
  const paths = s.features.filter(f => f.model === "stored-numerical-own-forecast");
  assert.equal(paths.length, 2); assert.deepEqual(paths.map(p => p.points.length), [2, 2]);
  preview.draftId = "older";
  assert.throws(() => scene(o, { previewId: "p", alternative: "orbit" }, { draft, preview }), { code: "INVALID_COMMAND" });
});
test("sensor FOV is explicitly a radius-limited illustrative model, not actual detector coverage", () => {
  const s = scene(observation(), { overlays: { coverage: true, standing: false, draft: false, gateways: false, uncertainty: false },
    coverageRadiusKm: 12345 });
  const f = s.features.find(f => f.kind === "coverage");
  assert.equal(f.radiusKm, 12345); assert.match(f.model, /not-sensor-range.*SNR/);
  assert.ok(s.notes.slice(0, 4).some(n => /NOT DETECTION RANGE/.test(n)));
  assert.ok(!s.features.some(f => ["path", "gateway"].includes(f.kind)));
});
test("default map footprints and the board agree on nominal live reach, excluding off and zero-duty sensors", async () => {
  const o = observation(), body = o.bodies[1];
  o.own = [{ ...o.own[0], x: body.x - 34000, y: body.y, systems: { sensor: { mode: "auto", width: 2 * Math.PI } },
    effectiveSensors: [{ moduleIds: ["sensor-1"], mode: "auto", width: 2 * Math.PI }] }];
  const board = () => Play.briefing(Play.commander(o)).state.board;
  const boardSite = () => board().sites[0];
  const footprints = () => scene(o, { overlays: { coverage: true } }).features.filter(f => f.kind === "coverage");
  assert.deepEqual(boardSite().coverage.receivers, ["a-1"]);
  assert.ok(footprints()[0].radiusKm >= 34000 && footprints()[0].radiusKm < 36000);
  assert.equal(footprints()[0].heading, 0, "Omnidirectional coverage needs no reported heading.");
  const tool = MapTool.createTool({ readView: () => Play.commander(o) });
  const caption = await tool.call({ overlays: { coverage: true } });
  assert.equal(caption.coverageModel.radiusKm, footprints()[0].radiusKm);
  assert.match(board().coverageModel, new RegExp(`${caption.coverageModel.radiusKm} km`));
  o.own[0].x -= 2000;
  assert.deepEqual(boardSite().coverage.receivers, []);
  assert.ok(Math.hypot(o.own[0].x - body.x, o.own[0].y - body.y) > footprints()[0].radiusKm);
  o.own[0].x += 2000;
  for (const sensor of [{ mode: "off" }, { mode: "auto", schedule: { duty: 0 } }]) {
    Object.assign(o.own[0].effectiveSensors[0], sensor);
    assert.deepEqual(boardSite().coverage.receivers, []);
    assert.deepEqual(footprints(), []);
  }
});
test("public site labels draw both the name and case-exact command bodyId", () => {
  const o = observation(); o.own = []; o.contacts = []; o.gateways = [];
  const r = MapTool.render(scene(o, { focus: { id: "planet-1", radiusKm: 2000 } }));
  const label = r.bodyLabels.find(l => l.id === "planet-1");
  assert.deepEqual(label.lines, ["EMBER", "planet-1"]);
  const pixels = pngPixels(r.png), { x, y } = label.positionPx;
  const pixel = (px, py) => pixels[Math.round(py) * (1280 + 1) + Math.round(px) + 1];
  assert.equal(pixel(x + 3, y + 26), pixels[1], "Lowercase p has no uppercase cap row.");
  assert.notEqual(pixel(x + 3, y + 29), pixels[1], "The exact lowercase ID is actually rasterized.");
});
test("each public layer boundary stays visible beyond it, with own outside count and true outward velocity", () => {
  for (const layer of [0, 1, 2]) {
    const o = observation(); o.layers = [1, .2, .05];
    const radius = o.rules.outerRadius * o.layers[layer];
    o.own = [{ ...o.own[0], id: "outside", layer, x: -radius * 5, y: 0, vx: -240, vy: 0 },
      { ...o.own[0], id: "on-ring", layer, x: radius, y: 0, vx: 0, vy: 0 },
      { ...o.own[0], id: "dead", layer, x: -radius * 6, alive: false }];
    const s = scene(o, { layer, overlays: { extraction: false, standing: false, draft: false } });
    assert.equal(s.boundary.radiusKm, radius); assert.equal(s.boundary.ownOutsideCount, 1);
    assert.equal(s.features.find(f => f.kind === "boundary").extraction, false);
    assert.ok(s.viewportKm.minX < -radius * 5 && s.viewportKm.maxX > radius);
    const r = MapTool.render(s);
    assert.ok(r.labelledIds.includes("system-boundary"));
    assert.equal(r.velocityArrows[0].motion, "OUTWARD"); assert.equal(r.velocityArrows[0].speedKmS, 240);
    assert.ok(r.velocityArrows[0].endPx.x < r.velocityArrows[0].startPx.x);
  }
  const o = observation(); o.own = []; o.contacts = []; o.gateways = [];
  const radius = 500000, angle = .271;
  const r = MapTool.render(scene(o, { layer: 2, focus: { center: { x: radius * Math.cos(angle),
    y: radius * Math.sin(angle) }, radiusKm: 1000 } }));
  const pixels = pngPixels(r.png), centerColors = [];
  for (let y = 377; y <= 383; y++) for (let x = 637; x <= 643; x++) centerColors.push(pixels[y * (1280 + 1) + x + 1]);
  assert.ok(centerColors.includes(2), "tight off-axis focus draws the actual boundary arc, not a coarse displaced chord");
  assert.ok(r.labelledIds.includes("system-boundary"));
});
test("overlapping delivered contacts retain all hypothesis counts, newest age and glyphs outside own marks", () => {
  const o = observation(); o.own = [{ ...o.own[0], x: 0, y: 0 }]; o.bodies = []; o.gateways = [];
  o.contacts = Array.from({ length: 15 }, (_, i) => ({ ...o.contacts[0], id: `evidence-${i}`, x: 0, y: 0,
    epoch: 850 + i }));
  const r = MapTool.render(scene(o, { focus: { center: { x: 0, y: 0 }, radiusKm: 1000 } }));
  assert.equal(r.contactClusters.length, 1);
  assert.deepEqual(r.contactClusters.map(c => c.count), [15]);
  assert.ok(r.contactClusters.every(c => c.labelled && c.glyphRadiusPx === 32));
  const enemy = r.contactClusters.find(c => c.affiliation === "non-allied");
  assert.equal(enemy.newestAgeSeconds, 36); assert.equal(enemy.newestEpoch, 864);
  assert.equal(enemy.oldestAgeSeconds, 50);
  assert.equal(new Set(r.contactClusters.flatMap(c => c.ids)).size, 15);
  const pixels = pngPixels(r.png), q = enemy.centerPx;
  assert.equal(pixels[Math.round(q.y) * (1280 + 1) + Math.round(q.x + 32) + 1], 4,
    "the magenta contact diamond remains visible outside the coincident blue hull glyph");
});
test("each drawn body is named, and a clipped physical body becomes a named edge indicator", () => {
  const o = observation(); o.own = []; o.contacts = []; o.gateways = [];
  o.bodies = [{ id: "body", name: "EMBER", kind: "planet", x: 0, y: 0, radius: 10 }];
  const args = { focus: { center: { x: 0, y: 0 }, radiusKm: 1000 } };
  o.bodies.push({ id: "moon-edge", name: "EMBER 1", kind: "moon", x: scene(o, args).viewportKm.minX + 40, y: 0, radius: 100 });
  o.bodies.push({ id: "moon-near", name: "EMBER 2", kind: "moon", x: 20, y: 0, radius: 1 });
  const r = MapTool.render(scene(o, args));
  assert.ok(r.bodyKeys.every(b => r.labelledIds.includes(b.id)));
  assert.equal(r.bodyKeys.find(b => b.id === "moon-edge").edgeIndicator, true);
  assert.equal(r.bodyKeys.find(b => b.id === "body").edgeIndicator, false);
  assert.deepEqual(r.bodyKeys.find(b => b.id === "body").ids, ["body", "moon-near"]);
  assert.equal(r.bodyKeys.reduce((n, b) => n + b.count, 0), 3);
});
test("PNG bytes, decoded scanlines and text result remain bounded for dense fleets and huge offscreen uncertainty", async () => {
  const o = observation();
  o.own = Array.from({ length: 60 }, (_, i) => ({ ...o.own[0], id: `own-${i}`, x: i * 500, y: i * 150 }));
  o.contacts = Array.from({ length: 300 }, (_, i) => ({ ...o.contacts[1], id: `track-${i}`, x: i * 300, y: i * 250,
    positionSigma: 1e15 }));
  const s = scene(o, { size: "large", overlays: { coverage: true },
    focus: { center: { x: 45000, y: 40000 }, radiusKm: 60000 } }), result = MapTool.render(s);
  assert.ok(result.png.length < MapTool.MAX_PNG_BYTES);
  assert.equal(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(result.png.readUInt32BE(16), 1600); assert.equal(result.png.readUInt32BE(20), 1200);
  const pixels = pngPixels(result.png);
  assert.equal(pixels.length, (1600 + 1) * 1200); assert.ok(pixels.some(v => v === 3));
  assert.equal(result.contactClusters.reduce((n, c) => n + c.count, 0), o.contacts.length,
    "screen clustering retains every delivered estimate instead of silently dropping unlabelled contacts");
  assert.ok(result.contactClusters.length < o.contacts.length);
  const tool = MapTool.createTool({ readView: () => Play.commander(o) });
  const value = await tool.call({}), store = new ResultStore(), delivered = store.publish(value);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered)) <= 4096);
  assert.doesNotMatch(JSON.stringify([...store.results]), /base64|iVBOR/);
});
test("MCP image content becomes SDK binaryResultsForLlm, independently of ResultStore text and completion budget", async t => {
  const store = new ResultStore(), tool = MapTool.createTool({ readView: () => Play.commander(observation()) });
  const bridge = await serveTools({ map: tool, seal: { completion: true, description: "seal", inputSchema: {},
    call: async () => ({ sealed: true }) } }, undefined, 3, store);
  t.after(() => bridge.close());
  const rpc = async (name, args = {}) => (await (await fetch(bridge.config.url, { method: "POST",
    headers: { ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    }) })).json()).result;
  const response = await rpc("map"), sdk = nativeToolResult(response);
  assert.equal(response.content[2].type, "image"); assert.equal(sdk.binaryResultsForLlm[0].mimeType, "image/png");
  assert.equal(sdk.binaryResultsForLlm[0].data, response.content[2].data);
  assert.equal(sdk.resultType, "success"); assert.doesNotMatch(sdk.textResultForLlm, /iVBOR/);
  assert.equal(store.results.size, 0); assert.ok(store.stats().publishedBytes < 4096);
  await rpc("map");
  assert.equal((await rpc("map")).isError, true, "map cannot spend the reserved completion call");
});
test("commander runtime registers read-only map in deployment/planning, but captain/debrief inventories exclude it", async t => {
  assert.ok(Player.gameplayToolNamesFor("deployment").includes("map"));
  assert.ok(Player.gameplayToolNamesFor("planning").includes("map"));
  assert.throws(() => MapTool.buildScene(Play.captain({ time: 0, own: {} })), { code: "INVALID_COMMAND" });
  const o = observation(), packet = { own: o.own[0], time: o.time, bodies: o.bodies, contacts: [],
    intelligence: { survey: {} }, standingOrders: { authority: {} }, fleetDirective: {} };
  assert.ok(!Object.hasOwn(Officer.toolsFor(packet, { tools: {} }), "map"));
  const dir = path.resolve(".test-work", `commander-map-${crypto.randomUUID()}`), playerFile = path.join(dir, "own.json");
  await fs.mkdir(dir, { recursive: true }); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await atomicJSON(playerFile, { url: "http://127.0.0.1:1", matchId: o.matchId, side: "a", token: "test-only" });
  const controller = path.join(dir, "controller"); await Player.initialize({ dir: controller, playerFile, model: "fixture" });
  let calls = 0, imageSeen = false;
  const runtime = Player.playerRuntime(controller, { request: async (url, options) => {
    assert.equal(options.method, "GET", "map must never mutate server state"); calls++; return Response.json(o);
  }, provider: { async run({ tools }) {
    assert.deepEqual(Object.keys(tools), Player.gameplayToolNames);
    const result = await tools.map.call({ focus: { id: "a-1" } });
    assert.match(tools.map.description, /spatial reasoning.*escort placement/);
    const blocks = await tools.map.binary(result, {}); imageSeen = blocks[0].mimeType === "image/png";
    throw Object.assign(new Error("fixture stop"), { code: "CAPTAIN_TRANSPORT" });
  } } });
  t.after(() => runtime.close()); await runtime.step();
  assert.ok(imageSeen); assert.ok(calls > 0);
});
