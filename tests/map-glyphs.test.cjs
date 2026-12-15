"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const UI = require("../tactical-ui.js");
const objects = [{ kind: "star" }, { kind: "planet" }, { kind: "moon" },
  { layer: 0, toLayer: 1 }, { layer: 2, toLayer: 1 }];
function context() {
  const calls = [];
  const ctx = { calls, shadowBlur: 0, globalAlpha: .4, stack: [],
    createLinearGradient() { return { addColorStop() {} }; },
    save() { this.stack.push({ shadowBlur: this.shadowBlur, globalAlpha: this.globalAlpha }); },
    restore() { Object.assign(this, this.stack.pop()); },
    stroke() { calls.push(["stroke", this.lineWidth, this.shadowBlur, this.globalAlpha]); },
    fill() { calls.push(["fill", this.shadowBlur]); } };
  for (const name of ["beginPath", "moveTo", "lineTo", "closePath", "arc", "setLineDash"])
    ctx[name] = (...args) => calls.push([name, ...args]);
  return ctx;
}
test("map body and directional portal kinds have distinct geometry without relying on colour", () => {
  assert.deepEqual(objects.map(UI.mapGlyphKind), ["star", "planet", "moon", "gateway-up", "gateway-down"]);
  assert.deepEqual(["star", "planet-1", "planet-1-moon-1"].map(id => UI.mapGlyphKind({ id })),
    ["star", "planet", "moon"], "legacy replay frames omit body kind");
  const paths = objects.map(object => {
    const ctx = context(); UI.mapGlyph(ctx, object, { x: 20, y: 20 }, 8, { glow: false });
    return JSON.stringify(ctx.calls.filter(c => c[0] !== "stroke"));
  });
  assert.equal(new Set(paths).size, objects.length);
});
test("body cores stay readable at distant zoom and radius growth is bounded", () => {
  for (const object of objects.slice(0, 3)) {
    const tiny = UI.mapGlyphRadius(object, 0), large = UI.mapGlyphRadius(object, 1e9);
    assert.ok(tiny * 2 >= 16); assert.ok(large >= tiny && large <= tiny + 3);
    assert.equal(UI.mapGlyphRadius(object, -5), tiny);
  }
  assert.ok(UI.mapGlyphRadius(objects[3]) < UI.mapGlyphRadius(objects[1]));
});
test("at orbital zoom the filled surface reaches the physical limb without expanding the glyph hit area", () => {
  for (const body of objects.slice(1, 3)) {
    const ctx = context(), core = UI.mapGlyphRadius(body, 46);
    UI.mapGlyph(ctx, body, { x: 100, y: 100 }, core, { surfaceRadius: 46 });
    assert.ok(core < 46);
    const fill = ctx.calls.findIndex(c => c[0] === "fill");
    assert.deepEqual(ctx.calls[fill - 1], ["arc", 100, 100, 46, 0, Math.PI * 2]);
    assert.ok(ctx.calls.filter(c => c[0] === "stroke").every(c => !c[2]));
  }
});
test("faded glyphs preserve their silhouettes and alpha, with no halo or second stroke", () => {
  for (const object of [...objects, { kind: "relic-candidate" }, { kind: "relic-fix" }]) {
    const ctx = context(); ctx.shadowBlur = 20;
    UI.mapGlyph(ctx, object, { x: 20, y: 20 }, undefined, { glow: false });
    const strokes = ctx.calls.filter(c => c[0] === "stroke");
    assert.equal(strokes.length, 1); assert.equal(strokes[0][2], 0); assert.equal(strokes[0][3], .4);
    assert.equal(ctx.shadowBlur, 20);
    assert.ok(ctx.calls.filter(c => c[0] === "fill").every(c => c[1] === 0));
  }
});
test("delivered fixes, candidates and secured sites do not collapse into one evidence mark", () => {
  const relic = { candidates: [{ bodyId: "a" }, { bodyId: "b" }],
    anchored: { fixes: [{ kind: "body", bodyId: "a" }] }, securedSites: { c: true } };
  assert.equal(UI.relicMarkerKind(relic, "a"), "relic-fix");
  assert.equal(UI.relicMarkerKind(relic, "b"), "relic-candidate");
  assert.equal(UI.relicMarkerKind(relic, "c"), null); assert.equal(UI.relicMarkerKind(relic, "unknown"), null);
  const shapes = ["relic-fix", "relic-candidate"].map(kind => {
    const ctx = context(); UI.traceMapGlyph(ctx, kind, { x: 0, y: 0 }, 12); return ctx.calls;
  });
  assert.ok(shapes[0].some(c => c[0] === "closePath"));
  assert.equal(shapes[1].some(c => c[0] === "closePath"), false);
});
test("the help map key shows every body, portal direction and delivered evidence glyph", async () => {
  const html = await fs.readFile(require.resolve("../spec.html"), "utf8");
  assert.match(html, /id="map-key"/);
  for (const kind of [...objects.map(UI.mapGlyphKind), "relic-candidate", "relic-fix"])
    assert.match(html, new RegExp(`data-map-glyph="${kind}"`));
  assert.match(html, /you cannot select faded glyphs from other layers/);
});
