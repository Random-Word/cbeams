"use strict";
const { performance } = require("node:perf_hooks");

function createProfile() {
  const start = performance.now();
  const metrics = { samplingMs: 0, snapshotMs: 0, observeMs: 0, encodingMs: 0,
    eventMs: 0, signatureMs: 0, simulationMs: 0, verificationMs: 0,
    callbacks: 0, snapshots: 0, observeCalls: 0 };
  function measure(field, fn) {
    const at = performance.now();
    try { return fn(); }
    finally { metrics[field] += performance.now() - at; }
  }
  function report() {
    const elapsedMs = performance.now() - start;
    // Snapshot/observe and signature are nested inside sampling; do not sum them.
    const replayMs = metrics.samplingMs + metrics.encodingMs + metrics.eventMs;
    return { ...metrics, elapsedMs, replayMs, reconstructionOtherMs: Math.max(0, elapsedMs - replayMs) };
  }
  return { metrics, measure, report };
}
module.exports = { createProfile };
