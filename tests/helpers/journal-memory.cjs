"use strict";
const B = require("../../system-battle.js");
const contacts = step => Array.from({ length: 256 }, (_, i) => ({ id: `contact-${i}`, ownerId: "receiver",
  covariance: Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, (_, c) =>
    (i + 1) / (r + c + step + 1.25))) }));
let previous = contacts(0);
global.gc();
const before = process.memoryUsage().heapUsed, deltas = [];
for (let step = 1; step <= 80; step++) {
  const next = contacts(step);
  deltas.push(B.flightDelta(previous, next));
  previous = next;
}
global.gc();
const heapGrowth = process.memoryUsage().heapUsed - before;
let restored = contacts(0);
for (const delta of deltas) restored = B.restoreFlights(restored, JSON.parse(JSON.stringify(delta)));
require("node:assert/strict").deepEqual(restored, previous);
console.log(JSON.stringify({ heapGrowth, samples: 256 * 80 }));
