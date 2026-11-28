"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../combat-passive.js"), "utf8");
const begin = source.indexOf("  function passiveDelayAt("), end = source.indexOf("\n  function ", begin + 1);
assert.ok(begin >= 0 && end > begin);
const delayAt = Function(`return (${source.slice(begin, end)});`)();

function originalDelay(data, row, index, estimate, x, y, epoch, span, instant, lightSpeed, delays) {
  if (!estimate || instant) return 0;
  const receivedAt = data[row], rx = data[row + 1], ry = data[row + 2], ux = estimate[2], uy = estimate[3];
  let delay = delays[index];
  for (let i = delay ? 2 : 4; i > 0; i--) {
    const dt = (receivedAt - delay - epoch) / span, dx = x + ux * dt - rx, dy = y + uy * dt - ry;
    delay = Math.sqrt(dx * dx + dy * dy) / lightSpeed;
  }
  return delays[index] = delay;
}

test("passive CV delay solves the finite-light equation independently of a stale warm start", () => {
  for (const velocity of [[0, 0], [300, -100], [-300, 100], [0, 580], [999, 0]]) {
    for (const receiver of [[0, 0], [-20000, 20000], [10000, 5000]]) for (const initial of [0, 99]) {
      const span = 4, epoch = 10, receivedAt = 10, x = 10000, y = 5000, c = 1000;
      const data = new Float64Array([receivedAt, ...receiver]), estimate = [x, y, velocity[0] * span, velocity[1] * span];
      const delays = new Float64Array([initial]), delay = delayAt(data, 0, 0, estimate, x, y, epoch, span, false, c, delays);
      const dt = (receivedAt - delay - epoch) / span;
      const residual = delay - Math.hypot(x + estimate[2] * dt - receiver[0], y + estimate[3] * dt - receiver[1]) / c;
      assert.ok(Number.isFinite(delay) && delay >= 0);
      assert.ok(Math.abs(residual) <= 64 * Number.EPSILON * Math.max(1, delay, Math.abs(receivedAt)), String(residual));
      assert.equal(delays[0], delay);
    }
  }
});

test("invalid CV trials retain iterative refusal-path arithmetic and instant mode bypasses delays", () => {
  const data = new Float64Array([10, -20000, 10000]);
  for (const velocity of [1000, 1200]) for (const initial of [0, 1]) {
    const estimate = [10000, 5000, velocity, 0], delays = new Float64Array([initial]);
    const expected = originalDelay(data, 0, 0, estimate, 10000, 5000, 8, 1, false, 1000, new Float64Array([initial]));
    assert.equal(delayAt(data, 0, 0, estimate, 10000, 5000, 8, 1, false, 1000, delays), expected);
    assert.equal(delayAt(data, 0, 0, estimate, 10000, 5000, 8, 1, true, 1000, delays), 0);
    assert.equal(delays[0], expected);
  }
});
