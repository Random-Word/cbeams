"use strict";
const assert = require("node:assert/strict");

async function acceptedReplay(server, url, matchId, token, boundary) {
  const saved = await server.waitForSave(matchId);
  assert.equal(saved.state, "durable");
  await server.waitForLiveReplay();
  const get = async (suffix = "") => {
    const response = await fetch(`${url}/api/replays/${matchId}${suffix}`, { headers: { "X-Cbeams-Token": token } });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  const { status, index } = await get();
  assert.equal(status, "ready");
  assert.equal(index.capture.mode, "live");
  assert.deepEqual(index.capture.gaps, []);
  assert.equal(index.boundaryRevision, saved.durableRevision);
  assert.equal(index.turn, boundary.turn);
  assert.equal(index.duration, boundary.time);
  const frames = await get(`/chunks/a/${index.chunks.length - 1}`);
  const frame = frames.at(-1);
  assert.equal(frame.time, boundary.time);
  assert.equal(frame.turn, boundary.turn);
  assert.ok(frame.ships.every(ship => ship.side === "a"));
  return { index, frame };
}

module.exports = { acceptedReplay };
