"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { lintCssText, lintVisualEffects } = require("../tools/lint-visual-effects.cjs");
const UI = require("../tactical-ui.js");

const reduce = rules => `@media (prefers-reduced-motion: reduce) { ${rules} }`;
const lint = css => lintCssText(css, "fixture.css");

test("all root stylesheets pass the visual-effect guard", () => {
  const { findings } = lintVisualEffects();
  assert.deepEqual(findings, []);
});

test("a non-frame keyframe cannot scale the two axes differently", () => {
  const [violation, ...rest] = lint(`
    /* lint-disable asymmetric-scale */
    @keyframes pulse { to { transform: translateX(1px) scale(1.18, 1.32); } }
    @keyframes glyph { to { transform: scale(1.2, 120%); } }
  `);
  assert.deepEqual(rest, []);
  assert.equal(violation.rule, "asymmetric-scale");
  assert.match(violation.message, /WHY:.*wide buttons.*border strokes.*pixel inset/);
});

test("a bordered pseudo-element cannot use even uniform scale", () => {
  const [violation, ...rest] = lint(`
    .cue::before { border: 1px solid; }
    .cue.ready::before { animation: 1s linear glow; }
    @keyframes glow { to { transform: scale(1.2); } }
    ${reduce(".cue.ready::before { animation-name: none; }")}
  `);
  assert.deepEqual(rest, []);
  assert.equal(violation.rule, "framed-scale");
  assert.match(violation.message, /WHY:.*border strokes.*outline-offset/);
});

test("named rings forbid scale even without a border declaration", () => {
  const findings = lint(`
    .map-ring { animation-name: grow; }
    @keyframes grow { to { transform: scale3d(1.2, 1.2, 1); } }
    ${reduce("* { animation: none !important; }")}
  `);
  assert.deepEqual(findings.map(f => f.rule), ["framed-scale"]);
});

test("expanding edges must have equal pixel offsets in both shorthand and longhand", () => {
  const findings = lint(`
    @keyframes ripple { to { inset: -4px -12px; } }
    @keyframes expansion { to { top: -4px; right: -4px; bottom: -4px; left: -12px; } }
    @keyframes balanced { from { inset: 0 0px; } to { inset: -12px; right: -12px; } }
  `);
  assert.deepEqual(findings.map(f => f.rule), ["asymmetric-inset", "asymmetric-inset"]);
  for (const f of findings) assert.match(f.message, /WHY:.*equal pixel offsets on all four sides/);
});

test("motion resets cover every selector, including distinct pseudo-elements", () => {
  const css = `
    .cue, .cue::before { animation: 1s pulse, 2s steps(2, end) fade; }
    .static { animation-name: none; }
    @keyframes pulse { to { opacity: .8; } }
  `;
  const missing = lint(css);
  assert.equal(missing.length, 2);
  assert.match(missing[0].message, /WHY:.*reduced-motion accessibility.*deterministic visual checks/);
  const [pseudo] = lint(css + reduce("* { animation: none !important; }"));
  assert.equal(pseudo.rule, "reduced-motion");
  assert.match(pseudo.message, /\.cue::before/);
  assert.deepEqual(lint(css + reduce("* { animation: none !important; } .cue::before { animation-name: none; }")), []);
});

test("a reset that loses the cascade or only applies conditionally is not a guard", () => {
  assert.deepEqual(lint(`
    ${reduce(".cue { animation: none; }")}
    .cue { animation: pulse 1s !important; }
    ${reduce("* { animation: none !important; } @supports (display: grid) { .cue { animation: none !important; } }")}
  `).map(f => f.rule), ["reduced-motion"]);
  assert.deepEqual(lint(`.cue { animation: pulse 1s; } ${reduce(".cue { animation:none; animation-name:pulse; }")}`)
    .map(f => f.rule), ["reduced-motion"]);
  assert.deepEqual(lint(`.cue { animation-name: var(--name); } ${reduce(".cue { animation: none; }")}`)
    .map(f => f.rule), ["static-animation"]);
});

const viewport = { width: 100, height: 80 };

test("frameRect adds the same padding on each side of a rectangular control", () => {
  assert.deepEqual(UI.frameRect({ left: 30, top: 35, right: 70, bottom: 45 }, 2, viewport),
    { left: 28, top: 33, width: 44, height: 14 });
});

test("frameRect clamps to viewport edges, with a margin independent of the padding", () => {
  assert.deepEqual(UI.frameRect({ left: 0, top: 0, right: 100, bottom: 80 }, 4, viewport, 2),
    { left: 2, top: 2, width: 96, height: 76 });
});

test("frameRect does not return negative dimensions for an offscreen rectangle", () => {
  assert.deepEqual(UI.frameRect({ left: 104, top: -20, right: 110, bottom: -5 }, 2, viewport),
    { left: 102, top: 2, width: 0, height: 0 });
});
