"use strict";
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

async function acceptedTurn(observe, turn, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const view = await observe();
    assert.notEqual(view.error?.code, "TRANSITION_FAILED", JSON.stringify(view.error));
    if (view.turn >= turn || view.phase === "complete") return view;
    assert.ok(Date.now() < deadline, `Waiting for turn ${turn}; still at ${view.turn} (${view.phase}, resolving=${view.resolving})`);
    await delay(50);
  }
}

module.exports = { acceptedTurn };
