"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const UI = require("../tactical-ui.js"), TG = require("../game-model.js"), Model = require("../combat-model.js");
const ship = (id, modules) => ({ id, name: id, modules: { hull: 1, ...modules }, orders: TG.defaultOrders({ modules }) });
const factory = ships => ship(`new-${ships.length}`, {});
const totals = ships => ships.reduce((sum, s) => sum + TG.cost(s), 0);

test("map labels keep their side as co-located contacts move and change width", () => {
  const viewport = { width: 900, height: 600 }, placements = new Map(), sides = new Map();
  for (let frame = 0; frame < 80; frame++) {
    const x = 225 + frame * 3, y = 270 + Math.sin(frame) * 2;
    const contacts = ["contact:1", "contact:2", "contact:3"].map((labelKey, i) =>
      ({ labelKey, x: x + i, y: y + i, priority: 6, fit: true, w: 69 + (frame + i) % 4 }));
    if (frame % 2) contacts.reverse();
    const occupied = [{ x: x - 13, y: y - 13, w: 28, h: 28 },
      { x: x + 17, y: y - 41 + frame % 2 * 8, w: 80, h: 26 }];
    contacts.sort(UI.compareMapLabels);
    assert.deepEqual(contacts.map(c => c.labelKey), ["contact:1", "contact:2", "contact:3"]);
    for (const contact of contacts) {
      const { labelKey } = contact;
      const r = UI.placeMapLabel(contact, contact.w, viewport, occupied, [], placements.get(labelKey));
      assert.ok(r, labelKey);
      if (frame === 0) sides.set(labelKey, r.side);
      assert.equal(r.side, sides.get(labelKey), `${labelKey} at frame ${frame}`);
      assert.ok(occupied.every(p => r.x >= p.x + p.w || r.x + r.w <= p.x || r.y >= p.y + p.h || r.y + r.h <= p.y));
      occupied.push({ x: r.x - 6, y: r.y - 2, w: r.w + 12, h: r.h + 4 });
      placements.set(labelKey, r);
    }
  }
  assert.equal(new Set(sides.values()).size, 2, "exercise both remembered sides");
});

test("a blocked map label moves to a nearby slot, then flips only when its side runs out of room", () => {
  const viewport = { width: 500, height: 500 }, label = { x: 200, y: 240, fit: true };
  const place = (l, obstacles, previous) => UI.placeMapLabel(l, 80, viewport, obstacles, [], previous);
  const first = place(label, []);
  const blocker = { x: first.x - 2, y: first.y, w: first.w + 30, h: first.h };
  const shifted = place(label, [blocker], first);
  assert.equal(shifted.side, first.side);
  assert.ok(Math.abs(shifted.dy - first.dy) <= 24);
  const retained = place(label, [], shifted);
  assert.equal(retained.dy, shifted.dy);
  const flipped = place({ ...label, x: 490 }, [], retained);
  assert.equal(flipped.side, -first.side);
  assert.ok(flipped.x + flipped.w < 490);
  assert.equal(place(label, [], flipped).side, flipped.side);
});

test("recorded evidence stays on its side when the wide caption runs into a panel", () => {
  const viewport = { width: 500, height: 500 }, label = { x: 200, y: 240, fit: true, evidence: true };
  const first = UI.placeMapLabel(label, 80, viewport, [], []);
  const panel = { x: 310, y: 0, w: 190, h: 500 };
  const next = UI.placeMapLabel(label, 80, viewport, [panel], [], first);
  assert.ok(next.x > label.x && next.x + next.w <= panel.x);
  const moved = UI.placeMapLabel({ ...label, x: 290 }, 80, viewport, [panel], [], next);
  assert.ok(moved.x + moved.w < 290);
});

test("map labels prefer a near slot on either side and recover from far offsets", () => {
  const viewport = { width: 500, height: 600 }, label = { x: 240, y: 300, fit: true };
  const place = (l, obstacles, previous) => UI.placeMapLabel(l, 80, viewport, obstacles, [], previous);
  const initial = place(label, []);
  const rightBlock = { x: 245, y: 185, w: 255, h: 415 };
  const flipped = place(label, [rightBlock], initial);
  assert.deepEqual([flipped.side, flipped.dy], [-1, -18], "prefer a close left slot over a distant right slot");

  const far = place(label, [{ ...rightBlock, x: 0, w: 500 }], initial);
  assert.deepEqual([far.side, far.dy], [1, -132], "use a distant slot only when neither side has a near slot");
  const recovered = place(label, [], far);
  assert.deepEqual([recovered.side, recovered.dy], [1, -18]);
  const edge = place({ ...label, x: 490 }, [], far);
  assert.deepEqual([edge.side, edge.dy], [-1, -18], "do not carry the old offset to the opposite side");
});

test("duplicate map label keys keep their own placements over successive frames", () => {
  const viewport = { width: 500, height: 600 }, placements = new Map(), seenKeys = new Map();
  for (let frame = 0; frame < 5; frame++) {
    seenKeys.clear();
    const occupied = [];
    for (let i = 0; i < 2; i++) {
      const label = { labelKey: "text:Same prefix", x: 240 + frame, y: 300 };
      const key = UI.mapLabelOccurrenceKey(label.labelKey, seenKeys);
      const r = UI.placeMapLabel(label, 80 + frame % 2, viewport, occupied, [], placements.get(key));
      assert.equal(r.side, i === 0 ? 1 : -1, `label ${i} swapped sides at frame ${frame}`);
      assert.equal(r.dy, -18);
      occupied.push(r);
      placements.set(key, r);
    }
    const literal = UI.mapLabelOccurrenceKey("text:Same prefix#2", seenKeys);
    assert.equal(placements.has(literal), false, "an authored suffix cannot alias the second occurrence");
  }
});

test("wide fitted map labels center above or below the anchor without covering its glyph", () => {
  const viewport = { width: 700, height: 600 }, label = { x: 350, y: 300, fit: true };
  const centered = UI.placeMapLabel(label, 350, viewport, [], [], null);
  assert.deepEqual([centered.x, centered.y, centered.side], [175, 282, 0]);
  const glyph = { x: 337, y: 287, w: 26, h: 26 };
  const clear = UI.placeMapLabel(label, 350, viewport, [glyph], [], centered);
  assert.ok(clear.y + clear.h <= glyph.y || clear.y >= glyph.y + glyph.h);
  assert.equal(UI.placeMapLabel(label, 685, viewport, [], [], null), null);
});

test("fire-control readout names own shield recovery and does not present shots as confirmed hits", () => {
  const result = UI.fireControlReadout({ targets: [{ contactId: "received-track", pulsesEmitted: 3,
    evidenceAge: 4, withheld: { "own-active-shield": 5 }, recovery: "Coordinate shield openings with sync-open / laser duty." }],
    warnings: [{ code: "OWN_SHIELD_FIRE_OBSTRUCTION", message: "Own raised shield blocks outgoing lasers.",
      recovery: "Choose sync-open with an explicit laser duty schedule." }] });
  assert.match(result.text, /own shield blocking/);
  assert.match(result.text, /Hits \/ enemy losses unconfirmed/);
  assert.match(result.tip, /sync-open/);
  assert.doesNotMatch(result.text, /undefined|stale fire: \?/);
});

test("fire-control readout names ranged training fixes and explains the binding policy", () => {
  const blocker = { contactId: "contact-a-training-1-3", reason: "hit-probability-floor",
    summary: "contact-a-training-1-3 hit probability is below the fire-policy floor (range or uncertainty too large)" };
  const { text } = UI.fireControlReadout({ blocker, targets: [{ contactId: "contact-a-1-2", pulsesEmitted: 0,
    allEvaluationsRejected: true, withheld: { "hit-probability-floor": 2 } }] });
  assert.match(text, /Contact A-1-3 fix too imprecise to fire \(Standard policy\) — close range or cue active sensor/);
  assert.match(text, /Contact A-1-2 · 0 pulses · target fix too imprecise/);
  assert.doesNotMatch(text, /unranged contact|fire-policy floor|contact-a-/);
  assert.match(UI.fireControlReadout({ blocker: { ...blocker, reason: "own-active-shield" } }).text,
    /Own shield blocks laser — sync shield to laser or re-face/);
  const speculative = UI.fireControlReadout({ blocker, standing: [{ firePolicy: "eliminate" }] }).text;
  assert.match(speculative, /\(Eliminate policy\)/);
  assert.doesNotMatch(speculative, /Standard|Eliminate allows/);
  assert.equal(blocker.reason, "hit-probability-floor");
});

test("optional landmarks do not exile a hull-clear callout across the workspace", () => {
  const hull = { x: 281, y: 555 }, end = { x: 481, y: 555 };
  const p = UI.dockCallout({ anchor: hull, hulls: [hull], width: 278, height: 303,
    viewport: { width: 1920, height: 1080 }, nearSegments: [[hull, end]],
    points: [{ x: 343, y: 523 }], obstacles: [{ left: 1738, top: 78, right: 1910, bottom: 219 }] });
  assert.ok(p.distance <= 80);
  assert.equal(UI.segmentIntersectsRect(hull, end,
    { left: p.x, right: p.x + 278, top: p.y, bottom: p.y + 303 }, 14), false);
});

test("arrival glyph centroid, entry hit target and velocity origin coincide under player-relative rotation", () => {
  const arrival = { layer: 2, radius: 450000, maxSpeed: 600 };
  for (const rotation of [0, .73, Math.PI, -2.4]) for (const entryBearing of [-2.2, 0, 1.8]) {
    const project = p => {
      assert.equal(p.layer, 2);
      return { x: 400 + (p.x * Math.cos(rotation) - p.y * Math.sin(rotation)) / 1000,
        y: 500 - (p.x * Math.sin(rotation) + p.y * Math.cos(rotation)) / 1000 };
    };
    const group = { entryBearing, heading: 1.7, speed: 240 };
    const { anchor, end, glyph } = UI.arrivalGeometry(group, arrival, project, rotation);
    const expected = project({ x: arrival.radius * Math.cos(entryBearing), y: arrival.radius * Math.sin(entryBearing), layer: 2 });
    assert.deepEqual(anchor, expected);
    let area = 0, x = 0, y = 0;
    glyph.forEach((p, i) => {
      const q = glyph[(i + 1) % glyph.length], cross = p.x * q.y - q.x * p.y;
      area += cross; x += (p.x + q.x) * cross; y += (p.y + q.y) * cross;
    });
    assert.ok(Math.hypot(x / (3 * area) - anchor.x, y / (3 * area) - anchor.y) < 1e-6);
    const angle = -group.heading - rotation, length = Math.hypot(end.x - anchor.x, end.y - anchor.y);
    assert.ok(Math.abs((end.x - anchor.x) / length - Math.cos(angle)) < 1e-10);
    assert.ok(Math.abs((end.y - anchor.y) / length - Math.sin(angle)) < 1e-10);
  }
});

test("instrument placement tests sparse trajectory segments, not just their endpoints", () => {
  const r = { left: 100, right: 200, top: 100, bottom: 200 };
  assert.equal(UI.segmentIntersectsRect({ x: 0, y: 150 }, { x: 300, y: 150 }, r, 0), true);
  assert.equal(UI.segmentIntersectsRect({ x: 150, y: 0 }, { x: 150, y: 300 }, r, 0), true);
  assert.equal(UI.segmentIntersectsRect({ x: 0, y: 0 }, { x: 300, y: 300 }, r, 0), true);
  assert.equal(UI.segmentIntersectsRect({ x: 0, y: 0 }, { x: 50, y: 50 }, r, 0), false);
  assert.equal(UI.segmentIntersectsRect({ x: 150, y: 150 }, { x: 150, y: 150 }, r, 0), true);
  assert.equal(UI.segmentIntersectsRect({ x: 0, y: 95 }, { x: 300, y: 95 }, r, 0), false);
  assert.equal(UI.segmentIntersectsRect({ x: 0, y: 95 }, { x: 300, y: 95 }, r), true);
});

test("selection docking clears sparse draft paths, handles and fixed instruments at viewport edges", () => {
  const viewport = { width: 1920, height: 1080 }, anchor = { x: 700, y: 540 };
  const segments = [[{ x: 700, y: 540 }, { x: 1900, y: 540 }]];
  const obstacles = [{ left: 1730, right: 1910, top: 78, bottom: 220 },
    { left: 1500, right: 1910, top: 1000, bottom: 1070 }];
  const p = UI.dockCallout({ viewport, anchor, width: 278, height: 440, segments, obstacles,
    points: [anchor, { x: 600, y: 650 }] });
  assert.equal(UI.segmentIntersectsRect(...segments[0], { left: p.x, right: p.x + 278, top: p.y, bottom: p.y + 440 }, 12), false);
  for (const q of [{ x: -300, y: 100 }, { x: 2000, y: 1200 }]) {
    const edge = UI.dockCallout({ viewport, anchor: q, width: 278, height: 440, obstacles });
    assert.ok(edge.x >= 8 && edge.y >= 76 && edge.x + 278 <= 1912 && edge.y + 440 <= 1068);
  }
  const timeline = { left: 10, right: 350, top: 988, bottom: 1070 };
  const corner = UI.dockCallout({ viewport, anchor: { x: -500000, y: 900000 }, width: 278, height: 330,
    obstacles: [...obstacles, timeline] });
  assert.ok(corner.x >= timeline.right || corner.y + 330 <= timeline.top,
    "off-screen corner parking must escape a fixed timeline, not merely clamp into it");
});

test("selection corner brackets are symmetric around the exact glyph center at fractional screen positions", () => {
  for (const center of [{ x: 600, y: 540 }, { x: 315.6, y: 710.25 }, { x: 1200.75, y: 98.125 }]) {
    const points = [], ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, stroke() {},
      moveTo(x, y) { points.push({ x, y }); }, lineTo(x, y) { points.push({ x, y }); } };
    UI.selectionBrackets(ctx, center);
    assert.equal(points.length, 12);
    assert.equal((Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2, center.x);
    assert.equal((Math.min(...points.map(p => p.y)) + Math.max(...points.map(p => p.y))) / 2, center.y);
    assert.ok(points.every(p => Math.abs(p.x - center.x) >= 6 && Math.abs(p.y - center.y) >= 6));
  }
});

test("tall and manually moved callouts cannot cover hull brackets even when every trajectory candidate overlaps", () => {
  const hulls = [{ x: 1121, y: 516 }, { x: 1122, y: 516 }], width = 278, height = 608;
  const segments = Array.from({ length: 30 }, (_, i) => [{ x: 0, y: 76 + i * 34 }, { x: 1920, y: 76 + i * 34 }]);
  for (const preferred of [undefined, { x: 982, y: 88 }]) {
    const p = UI.dockCallout({ anchor: hulls[0], viewport: { width: 1920, height: 1080 }, width, height, hulls, segments, preferred });
    assert.ok(p); assert.equal(p.hullClear, true); assert.equal(p.clear, false);
    for (const h of hulls) assert.ok(p.x + width <= h.x - 35 || p.x >= h.x + 35 ||
      p.y + height <= h.y - 35 || p.y >= h.y + 35, "24 px around each 11 px bracket is a hard exclusion");
  }
});

test("callout leaders start at the nearest edge, end at the bracket, and never cross the callout interior", () => {
  const rect = { left: 100, right: 378, top: 200, bottom: 808 };
  assert.equal(UI.calloutTether(rect, { x: 418, y: 516 }), null);
  for (const hull of [{ x: 600, y: 516 }, { x: 600, y: 950 }, { x: 40, y: 40 }]) {
    const line = UI.calloutTether(rect, hull);
    assert.ok(line.gap > 48);
    assert.equal(Math.max(Math.abs(line.to.x - hull.x), Math.abs(line.to.y - hull.y)), 12);
    assert.equal(UI.segmentIntersectsRect(line.from, line.to,
      { left: rect.left + 1, right: rect.right - 1, top: rect.top + 1, bottom: rect.bottom - 1 }, 0), false);
  }
});

test("zoom is cursor anchored, bounded and fast in every wheel delta mode", () => {
  const c = { x: 10, y: -40, scale: 2 }, p = { x: 710, y: 120 };
  const world = cam => [cam.x + (p.x - 400) / cam.scale, cam.y - (p.y - 300) / cam.scale];
  for (const factor of [1.5, .001, 1000]) {
    const next = UI.zoomAt(c, 800, 600, p, factor, .15, 60);
    world(next).forEach((v, i) => assert.ok(Math.abs(v - world(c)[i]) < 1e-9));
    assert.ok(next.scale >= .15 && next.scale <= 60);
  }
  assert.ok(UI.wheelFactor({ deltaY: -100, deltaMode: 0 }) > 1.49);
  assert.equal(UI.wheelFactor({ deltaY: 3, deltaMode: 1 }), UI.wheelFactor({ deltaY: 96, deltaMode: 0 }));
  assert.equal(UI.wheelFactor({ deltaY: 1, deltaMode: 2 }), UI.wheelFactor({ deltaY: 240, deltaMode: 0 }));
});

test("assembly moves, splits, merges and refunds conserve purchased modules atomically", () => {
  const input = [ship("a", { drive: 3, sensor: 1 }), ship("b", { laser: 1 })], snapshot = JSON.stringify(input);
  const moved = UI.fleetEdit(input, { kind: "move", source: "a", target: "b", type: "drive", index: 2 }, factory);
  assert.equal(moved.ships[0].modules.drive, 2);
  assert.equal(moved.ships[1].modules.drive, 1);
  assert.equal(totals(moved.ships), totals(input));
  const split = UI.fleetEdit(moved.ships, { kind: "move", source: "a", type: "sensor", index: 1 }, factory);
  assert.equal(split.ships.length, 3); assert.equal(totals(split.ships), totals(input));
  const merged = UI.fleetEdit(split.ships, { kind: "merge", source: split.selectedId, target: "b" }, factory);
  assert.equal(merged.ships.length, 2); assert.equal(totals(merged.ships), totals(input));
  const refunded = UI.fleetEdit(merged.ships, { kind: "refund", source: "b", type: "sensor" }, factory);
  assert.equal(totals(refunded.ships), totals(input) - TG.MODULE_COSTS.sensor);
  assert.equal(JSON.stringify(input), snapshot);
  assert.throws(() => UI.fleetEdit(input, { kind: "move", source: "a", target: "b", type: "sensor", index: 9 }, factory), /no longer exists/);
  assert.throws(() => UI.fleetEdit(input, { kind: "add", type: "focus" }, factory), /Invalid module/);
  assert.throws(() => UI.fleetEdit(input, { kind: "merge", source: "a" }, factory), /Choose a ship/);
  assert.equal(UI.fleetEdit([ship("a", { drive: 1 }), ship("b", { drive: 8 })],
    { kind: "merge", source: "a", target: "b" }, factory).ships[0].modules.drive, 9);
  assert.equal(JSON.stringify(input), snapshot);
});

test("explicit module missions survive transfers and every resulting order validates", () => {
  const a = ship("a", { sensor: 3, shield: 1 }), b = ship("b", { sensor: 1 });
  const template = TG.groupsFor(a, "sensor")[0];
  a.orders.sensor.groups = [
    { ...template, id: "search", name: "Search", moduleIds: ["a:sensor-1", "a:sensor-3"] },
    { ...template, id: "paint", name: "Paint", moduleIds: ["a:sensor-2"], width: .5, focusWidth: .4, active: false },
  ];
  Object.assign(a.orders.shield, { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" });
  const result = UI.fleetEdit([a, b], { kind: "move", source: "a", target: "b", type: "sensor", index: 2 }, factory);
  const [source, target] = result.ships;
  assert.deepEqual(source.orders.sensor.groups[0].moduleIds, ["a:sensor-1", "a:sensor-2"]);
  assert.equal(source.orders.shield.syncGroupId, "search");
  assert.equal(target.orders.sensor.groups[1].active, false);
  assert.deepEqual(target.orders.sensor.groups[1].moduleIds, ["b:sensor-2"]);
  for (const s of result.ships) { Model.validateOrders(s.orders); Model.validateTaskGroups(s); }
  const final = UI.fleetEdit(result.ships, { kind: "merge", source: "a", target: "b" }, factory);
  assert.equal(totals(final.ships), totals([a, b]));
  for (const s of final.ships) { Model.validateOrders(s.orders); Model.validateTaskGroups(s); }
});

test("removing sync hardware, carrier merges and objective transfers are safe", () => {
  const a = ship("a", { drive: 1, laser: 1, shield: 1 }), b = ship("b", { drive: 1 });
  a.objective = true;
  Object.assign(a.orders.shield, { strategy: "sync-open", syncSystem: "laser" });
  const result = UI.fleetEdit([a, b], { kind: "refund", source: "a", type: "laser" }, factory);
  assert.equal(result.ships[0].orders.shield.strategy, "steady");
  const reserve = { ...ship("r", { warhead: 1 }), carrierId: "a" };
  assert.throws(() => UI.fleetEdit([a, b, reserve], { kind: "remove", source: "a" }, factory), /reserves/);
  const merged = UI.fleetEdit([a, b, reserve], { kind: "merge", source: "a", target: "b" }, factory);
  assert.equal(merged.ships.find(s => s.id === "b").objective, true);
  assert.equal(merged.ships.find(s => s.id === "r").carrierId, "b");
  assert.throws(() => UI.fleetEdit([a, b, reserve], { kind: "merge", source: "a", target: "r" }, factory), /independent/);
});

test("off-screen threat placement uses delivered enemy ranged estimates, coalesces and clears instruments", () => {
  const options = { time: 500, layer: 0, scales: [1, .25, .0625], width: 1920, height: 1080,
    point: p => ({ x: p.x + 960, y: p.y + 540 }), insets: { left: 16, right: 16, top: 64, bottom: 28 },
    obstacles: [{ left: 1800, right: 1920, top: 400, bottom: 620 }] };
  const contact = (id, x, y, patch = {}) => ({ id, x, y, kind: "track", deliveredAt: 260, ...patch });
  const contacts = [contact("on", 0, 0), contact("off", 4000, 0), contact("near", 4000, 20),
    contact("friendly", -4000, 0, { kind: "friendly" }), contact("future", -4000, 0, { deliveredAt: 501 }),
    contact("bearing", -4000, 0, { kind: "bearing" }), contact("unranged", NaN, 0),
    contact("layer", 10, 10, { layer: 1 })];
  const groups = UI.edgeThreats(contacts, options);
  assert.deepEqual(groups.flatMap(g => g.contacts.map(c => c.id)).sort(), ["layer", "near", "off"]);
  assert.equal(groups.find(g => g.contacts.some(c => c.id === "off")).contacts.length, 2);
  assert.ok(groups.every(g => !options.obstacles.some(r => g.x + 32 > r.left && g.x - 32 < r.right && g.y + 18 > r.top && g.y - 18 < r.bottom)));
  const spread = Array.from({ length: 12 }, (_, i) => contact(String(i), Math.cos(i * Math.PI / 6) * 4000, Math.sin(i * Math.PI / 6) * 4000));
  const capped = UI.edgeThreats(spread, { ...options, obstacles: [] });
  assert.equal(capped.length, 6);
  assert.equal(capped.reduce((n, g) => n + g.contacts.length + (g.overflow || 0), 0), 12);
});

test("standing draft and sealed paths have non-colour state differences", () => {
  assert.deepEqual(UI.pathState(false, false), { kind: "standing", dash: [], glyph: null });
  assert.deepEqual(UI.pathState(false, true), { kind: "draft", dash: [5, 5], glyph: "draft" });
  assert.deepEqual(UI.pathState(true, true), { kind: "sealed", dash: [], glyph: "lock" });
});
