"use strict";
// Opt-in operator probe: instrument real legacy detector calls without changing
// their inputs, return values, clocks, publication buffers or checkpoint state.
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const assert = require("node:assert/strict");
module.exports = function audit(source) {
  const rows = new Map(), produced = new Map();
  function row(id) {
    if (!rows.has(id)) rows.set(id, { scans: new Map(), channels: {}, localDeliveries: 0, relayDeliveries: 0,
      resolvedModuleRays: 0, rejected: 0 });
    return rows.get(id);
  }
  const probe = {
    scan(receiver, task, time) {
      const r = row(receiver.id);
      r.scans.set(time, (r.scans.get(time) || 0) + 1);
    },
    report(report, rays) {
      assert.equal(produced.has(report.observationId), false, "detector identities must be unique");
      const r = row(report.observerId), channel = r.channels[report.channel] ||= { observations: 0, scans: new Map() };
      channel.observations++;
      channel.scans.set(report.scanId, (channel.scans.get(report.scanId) || 0) + 1);
      r.resolvedModuleRays += rays.length;
      produced.set(report.observationId, { observerId: report.observerId, scanId: report.scanId,
        epoch: report.epoch, receivedAt: report.receivedAt });
    },
    deliver(message) {
      const original = produced.get(message.observationId);
      assert.ok(original, "relays retain an original detector identity");
      for (const field of ["scanId", "epoch", "receivedAt"]) assert.equal(message[field], original[field]);
      const r = row(message.receiverId);
      r[message.sentAt === undefined ? "localDeliveries" : "relayDeliveries"]++;
      if (message.kind === "rejected") r.rejected++;
    }
  };
  const filename = path.join(source, "combat-model.js");
  let text = "const worldGrowthProbe = module.growthAudit;\n" + fs.readFileSync(filename, "utf8");
  const edits = [
    ["function measureModules(receiver, obs, t, task) {",
      "function measureModules(receiver, obs, t, task) { worldGrowthProbe.scan(receiver, task, t);"],
    ['            enqueue("report", report);\n            if (study)',
      '            worldGrowthProbe.report(report, returnRay.rays);\n            enqueue("report", report);\n            if (study)'],
    ["        obs.seen.set(m.observationId, t);",
      "        worldGrowthProbe.deliver(m);\n        obs.seen.set(m.observationId, t);"]
  ];
  for (const [before, after] of edits) {
    assert.equal(text.split(before).length, 2, "probe requires a unique source anchor");
    text = text.replace(before, after);
  }
  assert.equal(require.cache[filename], undefined, "install the audit before loading the engine");
  const instrumented = new Module(filename, module);
  instrumented.filename = filename; instrumented.paths = Module._nodeModulePaths(source);
  instrumented.growthAudit = probe;
  require.cache[filename] = instrumented;
  instrumented._compile(text, filename);
  instrumented.loaded = true;
  return world => {
    const Fleet = require(path.join(source, "fleet-intelligence.js"));
    return world.ships.map(ship => {
      const r = row(ship.id), seen = ship.receivedIntel?.seen || {};
      const classes = { records: 0, observationReferences: 0, reportFlags: 0, metadata: 0 }, origins = {}, contactReportIds = new Set();
      let surveyRecords = 0;
      for (const [key, value] of Object.entries(seen)) {
        if (key.startsWith("observation:")) {
          if (value === true) classes.observationReferences++;
          else {
            classes.records++;
            const record = Fleet.observationRecord(ship, key.slice("observation:".length));
            contactReportIds.add(record.provenance.evidenceId);
            const origin = record.measurement.sourceId;
            origins[origin] = (origins[origin] || 0) + 1;
            if (!record.measurement.scanId) surveyRecords++;
          }
        } else if (value === true) classes.reportFlags++;
        else classes.metadata++;
      }
      const times = [...r.scans.keys()].sort((a, b) => a - b);
      const survey = ship.receivedIntel?.bearings || [], friendly = Object.values(ship.receivedIntel?.friendly || {});
      const surveyIds = new Set(survey.map(ray => ray.provenance.evidenceId));
      const friendlyIds = new Set(friendly.map(report => report.provenance?.evidenceId));
      const flagKinds = { contact: 0, survey: 0, friendly: 0, other: 0 };
      for (const [key, value] of Object.entries(seen)) if (value === true && !key.startsWith("observation:"))
        flagKinds[contactReportIds.has(key) ? "contact" : surveyIds.has(key) ? "survey" : friendlyIds.has(key) ? "friendly" : "other"]++;
      const histogram = {};
      for (let i = 1; i < times.length; i++) {
        const dt = (times[i] - times[i - 1]).toFixed(6);
        histogram[dt] = (histogram[dt] || 0) + 1;
      }
      return { id: ship.id, sensorModules: ship.inventory.filter(m => m.type === "sensor").length,
        seenClasses: classes, reportFlagKinds: flagKinds, origins, recordsWithoutScan: surveyRecords,
        surveyBearings: survey.length,
        surveyByOrigin: Object.fromEntries([...new Set(survey.map(ray => ray.observerId))]
          .map(id => [id, survey.filter(ray => ray.observerId === id).length])),
        scanEpochs: times.length, exposureJobs: [...r.scans.values()].reduce((a, b) => a + b, 0), scanIntervals: histogram,
        channels: Object.fromEntries(Object.entries(r.channels).map(([name, c]) => [name, {
          observations: c.observations, scansWithReturns: c.scans.size,
          returnsPerScan: Object.fromEntries([...new Set(c.scans.values())].sort((a, b) => a - b)
            .map(n => [n, [...c.scans.values()].filter(v => v === n).length]))
        }])), localDeliveries: r.localDeliveries, relayDeliveries: r.relayDeliveries,
        resolvedModuleRays: r.resolvedModuleRays, rejected: r.rejected };
    });
  };
};
