"use strict";
const assert = require("node:assert/strict");
const numeric = new Set(["epoch", "delay", "residual", "time", "x", "y", "vx", "vy"]);
function assertCausalSamplesClose(actual, expected, tolerance = 1e-8) {
  if (!actual || !expected) return assert.equal(actual, expected);
  const state = sample => Object.fromEntries(Object.entries(sample).filter(([key]) => !numeric.has(key)));
  assert.deepEqual(state(actual), state(expected));
  for (const key of numeric)
    assert.ok(Math.abs(actual[key] - expected[key]) <= tolerance, `${key}: ${actual[key]} vs ${expected[key]}`);
}
module.exports = { assertCausalSamplesClose };
