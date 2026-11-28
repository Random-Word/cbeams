"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const R = require("../resource-monitor.cjs");
const available = value => ({ status: "available", value });
const sampleProfile = { version: 1, profile: "test", rules: {
  rssBytes: { scope: "test process", unit: "bytes", normal: 100, warning: 100, critical: 200, action: "Inspect." },
  diskAvailableBytes: { scope: "shared disk", unit: "bytes", direction: "low", normal: 100, warning: 100, critical: 20, action: "Notify." }
} };
async function workspace(t) {
  const dir = path.join(".test-work", `resources-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
function fakeMonitor(extra = {}) {
  return R.createMonitor({ pid: 123, logDir: ".",
    processReader: async () => ({ status: "available", identity: "host-start-1", rssBytes: 150, cpuTotalMs: 10 }),
    capacityReader: async () => ({ status: "available", availableBytes: 200, availablePercent: 50 }),
    inventoryReader: async () => ({ status: "available", bytes: 10, entries: 1 }), profile: sampleProfile, ...extra });
}
test("budget boundaries are advisory; critical escalation, coalescing, recovery and rearm", () => {
  let result = R.evaluate({ rssBytes: available(100), diskAvailableBytes: available(100) }, {}, sampleProfile, 0);
  assert.equal(result.states.rssBytes.level, "healthy");
  assert.equal(result.states.diskAvailableBytes.level, "healthy");
  result = R.evaluate({ rssBytes: available(101), diskAvailableBytes: available(99) }, result.states, sampleProfile, 1);
  assert.equal(result.alerts.length, 2);
  assert.equal(result.alerts[0].severity, "warning");
  assert.equal(result.alerts[0].threshold, 100);
  assert.equal(result.alerts[0].kind, "advisory-target");
  let next = R.evaluate({ rssBytes: available(150), diskAvailableBytes: available(90) }, result.states, sampleProfile, 2);
  assert.equal(next.alerts.length, 0);
  next = R.evaluate({ rssBytes: available(201), diskAvailableBytes: available(19) }, next.states, sampleProfile, 3);
  assert.equal(next.alerts.length, 2);
  assert.ok(next.alerts.every(row => row.severity === "critical"));
  next = R.evaluate({ rssBytes: available(0), diskAvailableBytes: available(101) }, next.states, sampleProfile, 4);
  assert.ok(next.alerts.every(row => row.severity === "healthy"));
  next = R.evaluate({ rssBytes: available(101), diskAvailableBytes: available(101) }, next.states, sampleProfile, 5);
  assert.equal(next.alerts.length, 1);
});
test("unavailable, partial and permission errors are not zero/healthy and transitions coalesce", () => {
  let result = R.evaluate({}, {}, sampleProfile);
  assert.equal(result.states.rssBytes.level, "unavailable");
  assert.equal(result.alerts[0].current, null);
  result = R.evaluate({}, result.states, sampleProfile);
  assert.equal(result.alerts.length, 0);
  result = R.evaluate({ rssBytes: { status: "error", reason: "EACCES" },
    diskAvailableBytes: { status: "partial", reason: "INVENTORY_LIMIT" } }, result.states, sampleProfile);
  assert.equal(result.states.rssBytes.level, "error");
  assert.equal(result.states.diskAvailableBytes.level, "partial");
  assert.throws(() => R.evaluate({ rssBytes: available(NaN) }, {}, sampleProfile), /Invalid metric/);
});
test("profile rejects invalid thresholds, unknown metrics and unbounded or empty configuration", () => {
  for (const profile of [{}, { ...sampleProfile, rules: {} }, { ...sampleProfile, rules: { secret: sampleProfile.rules.rssBytes } },
    { ...sampleProfile, rules: { rssBytes: { ...sampleProfile.rules.rssBytes, critical: 1 } } },
    { ...sampleProfile, rules: { rssBytes: { ...sampleProfile.rules.rssBytes, warning: Infinity } } }])
    assert.throws(() => R.validateProfile(profile), /resource/);
  assert.throws(() => R.createMonitor({ pid: -1, logDir: "." }), /Supply/);
  assert.throws(() => R.createMonitor({ pid: 1, logDir: ".", pids: Array(65).fill(2) }), /Supply/);
});
test("process reader distinguishes known RSS, CPU, PID identity, unsupported, gone and denied", async () => {
  const result = await R.readProcess(123, { platform: "darwin", run: async () =>
    ({ stdout: "123 1024 01:02.50 Fri Oct 16 17:00:00 2026\n" }) });
  assert.equal(result.rssBytes, 1048576);
  assert.equal(result.cpuTotalMs, 62500);
  assert.match(result.identity, /^[a-f0-9]{64}$/);
  assert.equal((await R.readProcess(123, { platform: "other" })).status, "unsupported");
  const absent = async () => { throw Object.assign(new Error(""), { code: 1, stderr: "" }); };
  const gone = await R.readProcess(123, { platform: "linux", run: absent,
    kill: () => { throw Object.assign(new Error(""), { code: "ESRCH" }); } });
  assert.equal(gone.status, "gone");
  const denied = await R.readProcess(123, { platform: "linux", run: absent,
    kill: () => { throw Object.assign(new Error(""), { code: "EPERM" }); } });
  assert.equal(denied.reason, "EPERM");
  assert.equal((await R.readProcess(123, { platform: "linux", run: async () =>
    ({ stdout: "unexpected" }) })).reason, "PROCESS_FORMAT");
});
test("capacity floors and read failures retain shared-machine scope", async () => {
  assert.deepEqual(await R.readCapacity(".", { statfs: async () => ({ bsize: 10, bavail: 5, blocks: 100 }) }),
    { status: "available", availableBytes: 50, availablePercent: 5 });
  assert.equal((await R.readCapacity(".", { statfs: async () => {
    throw Object.assign(new Error("private path not emitted"), { code: "EACCES" });
  } })).reason, "EACCES");
  const monitor = fakeMonitor({ capacityReader: async () => ({ status: "available", availableBytes: 10, availablePercent: 1 }) });
  const sample = await monitor.sample();
  assert.equal(sample.states.diskAvailableBytes.level, "critical");
  assert.equal(sample.policy, "advisory-only");
  assert.equal(JSON.stringify(sample).includes("private path"), false);
});
test("bounded inventories avoid symlink traversal, report partial work and never mask read errors", async t => {
  const dir = await workspace(t);
  await fs.mkdir(path.join(dir, "inside"));
  await fs.writeFile(path.join(dir, "inside", "one"), "12345");
  await fs.symlink(path.resolve(dir, "inside"), path.join(dir, "link"));
  let result = await R.inventory(dir);
  assert.equal(result.status, "available");
  assert.equal(result.bytes, 5);
  result = await R.inventory(dir, { maxEntries: 1 });
  assert.equal(result.status, "partial");
  assert.equal(result.bytes, undefined);
  assert.equal((await R.inventory(dir, { maxMs: 1, clock: (() => { let n = 0; return () => n++; })() })).status, "partial");
  result = await R.inventory(dir, { io: { opendir: async () => {
    throw Object.assign(new Error("sensitive"), { code: "EACCES" });
  } } });
  assert.equal(result.status, "error");
  assert.equal(result.reason, "EACCES");
});
test("monitor state is bounded, persisted coalescing works, and PID reuse/disappearance resets growth", async () => {
  let identity = "one", rss = 150, gone = false, scans = 0;
  const options = {
    processReader: async () => gone ? { status: "gone", reason: "PID_DISAPPEARED" } :
      ({ status: "available", identity, rssBytes: rss, cpuTotalMs: 12 }),
    inventoryReader: async () => { scans++; return { status: "available", bytes: 10, entries: 1 }; }
  };
  const monitor = fakeMonitor(options);
  let result = await monitor.sample({ now: 100000 });
  assert.equal(result.states.rssBytes.level, "warning");
  const restored = fakeMonitor({ ...options, state: JSON.parse(JSON.stringify(monitor.state())) });
  result = await restored.sample({ now: 130000 });
  assert.equal(result.alerts.length, 0);
  rss = 190;
  result = await restored.sample({ now: 160000 });
  assert.equal(result.metrics.rssGrowthBytesPerMinute.value, 80);
  identity = "two";
  result = await restored.sample({ now: 190000 });
  assert.equal(result.metrics.rssGrowthBytesPerMinute.status, "unavailable");
  assert.equal(result.metrics.rssGrowthBytesPerMinute.reason, "PID_REUSED");
  assert.equal(result.alerts[0].severity, "identity-changed");
  assert.equal(result.metrics.rssBytes.status, "identity-changed");
  result = await restored.sample({ now: 200000 });
  assert.equal(result.metrics.rssBytes.status, "identity-changed", "never silently attach a reused PID");
  gone = true;
  result = await restored.sample({ now: 220000 });
  assert.equal(result.states.rssBytes.level, "gone");
  assert.equal(scans, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(restored.state())) < 10000);
});
test("associated RSS is a registered-PID sum, never an implicit process tree estimate", async () => {
  let result = await fakeMonitor().sample();
  assert.equal(result.metrics.associatedRssBytes.status, "unavailable");
  result = await fakeMonitor({ pids: [234, 234] }).sample();
  assert.equal(result.processes.length, 2);
  assert.equal(result.metrics.associatedRssBytes.value, 300);
  result = await fakeMonitor({ pids: [234], processReader: async pid => pid === 123 ?
    { status: "available", identity: "one", rssBytes: 150, cpuTotalMs: 1 } : { status: "error", reason: "EPERM" } }).sample();
  assert.equal(result.metrics.associatedRssBytes.status, "unavailable");
});
test("retained growth uses completed inventories, keeps cadence, and reports partial scans explicitly", async () => {
  let bytes = 100, partial = false, scans = 0;
  const monitor = fakeMonitor({ inventoryReader: async () => {
    scans++;
    return partial ? { status: "partial", reason: "INVENTORY_LIMIT", lowerBoundBytes: 20 } :
      { status: "available", bytes, entries: 1 };
  } });
  let result = await monitor.sample({ now: 1000000 });
  assert.equal(result.metrics.retainedGrowthBytesPerMinute.status, "unavailable");
  bytes = 250;
  result = await monitor.sample({ now: 1300000 });
  assert.equal(result.metrics.retainedGrowthBytesPerMinute.value, 30);
  result = await monitor.sample({ now: 1330000 });
  assert.equal(result.metrics.retainedGrowthBytesPerMinute.value, 30);
  assert.equal(scans, 2);
  partial = true;
  result = await monitor.sample({ now: 1600000 });
  assert.equal(result.metrics.retainedBytes.status, "partial");
  assert.equal(result.metrics.retainedGrowthBytesPerMinute.status, "unavailable");
});
test("recorder has explicit measured turn/write/network values, and missing device/provider/GC are unavailable", async () => {
  const recorder = R.createRecorder();
  recorder.recordTurn({ nonOfficerResidenceMs: 32000, logicalWriteBytes: 100, incrementalRecordingBytes: 10, archiveGrowthBytes: 5 });
  recorder.httpRequest(3); recorder.httpResponse(7);
  const snapshot = recorder.snapshot();
  assert.equal(snapshot.metrics.writeAmplification, 10);
  assert.equal(snapshot.metrics.localHttpTotalBytes, 10);
  assert.equal(snapshot.metrics.providerApplicationTotalBytes, undefined);
  assert.equal(snapshot.metrics.physicalWriteBytes, undefined);
  assert.equal(snapshot.metrics.gcCount, undefined);
  assert.throws(() => recorder.recordTurn({ unknown: 2 }), /Turn metrics/);
  assert.throws(() => recorder.httpRequest(-1), /Byte increments/);
  const monitor = fakeMonitor({ pid: process.pid });
  let result = await monitor.sample({ now: snapshot.at, snapshot });
  assert.equal(result.metrics.heapUsedBytes.status, "available");
  assert.equal(result.metrics.providerWireBytes.status, "unavailable");
  assert.equal(result.metrics.devicePhysicalWriteBytes.status, "unavailable");
  recorder.providerApplication(100);
  const next = recorder.snapshot(); next.at = snapshot.at + 30000;
  result = await monitor.sample({ now: next.at, snapshot: next });
  assert.equal(result.metrics.localHttpBytesPerSecond.value, 0);
  assert.equal(result.metrics.providerApplicationBytesPerSecond.status, "unavailable");
  recorder.providerApplication(60); recorder.httpResponse(30);
  const third = recorder.snapshot(); third.at = next.at + 30000;
  result = await monitor.sample({ now: third.at, snapshot: third });
  assert.equal(result.metrics.providerApplicationBytesPerSecond.value, 2);
  assert.equal(result.metrics.localHttpBytesPerSecond.value, 1);
  recorder.recordTurn({ incrementalRecordingBytes: 0, logicalWriteBytes: 10 });
  assert.equal(recorder.snapshot().metrics.writeAmplification, undefined);
  recorder.close();
});
test("stale/wrong PID/invalid snapshots explicitly error without leaking payloads", async () => {
  const monitor = fakeMonitor();
  for (const snapshot of [
    { version: 1, pid: 123, identity: "one", at: 1, metrics: {} },
    { version: 1, pid: 124, identity: "one", at: 200000, metrics: {} },
    { version: 1, pid: 123, identity: "one", at: 200000, metrics: { hidden: 1 } }
  ]) {
    const sample = await monitor.sample({ now: 200000, snapshot });
    assert.equal(sample.metrics.heapUsedBytes.status, "error");
    assert.equal(sample.metrics.heapUsedBytes.reason, "RESOURCE_SNAPSHOT");
  }
});
test("failed counters remain explicitly erroneous in operator snapshots instead of appearing as zero traffic", async t => {
  t.mock.method(fsSync, "writeSync", () => 0);
  const recorder = R.createRecorder();
  assert.equal(R.recordSafely(recorder, "httpResponse", -1), false);
  const snapshot = recorder.snapshot();
  const result = await fakeMonitor({ pid: process.pid }).sample({ now: snapshot.at, snapshot });
  assert.equal(result.instrumentation.status, "error");
  assert.equal(result.metrics.localHttpTotalBytes.status, "error");
  assert.equal(result.metrics.httpResponseBytes.reason, "COUNTER_INCOMPLETE");
  assert.equal(R.recordSafely(recorder, "httpResponse", 10), true);
  assert.deepEqual(recorder.snapshot().instrumentation.incompleteCounters, ["httpResponse"]);
  const recovered = await fakeMonitor({ pid: process.pid }).sample({ snapshot: recorder.snapshot() });
  assert.equal(recovered.metrics.localHttpTotalBytes.status, "error", "a lost counter interval is not repaired by a later increment");
});
test("completed-turn timing retains actual workload/age and does not compare short or unscoped windows as 600s", async () => {
  const recorder = R.createRecorder(), monitor = fakeMonitor({ pid: process.pid });
  const now = Date.now();
  recorder.recordTurn({ nonOfficerResidenceMs: 40000 });
  let result = await monitor.sample({ now, snapshot: recorder.snapshot() });
  assert.equal(result.metrics.nonOfficerResidenceMs.status, "not-applicable");
  assert.equal(result.latestTurn.status, "unscoped");
  recorder.recordTurn({ nonOfficerResidenceMs: 40000 }, { turn: 3, simulatedSeconds: 60, completedAt: now - 10000 });
  result = await monitor.sample({ now, snapshot: recorder.snapshot() });
  assert.equal(result.metrics.nonOfficerResidenceMs.status, "not-applicable");
  assert.equal(result.metrics.nonOfficerResidenceMs.measuredValue, 40000);
  assert.equal(result.latestTurn.turn, 3);
  assert.equal(result.latestTurn.simulatedSeconds, 60);
  assert.equal(result.latestTurn.ageMs, 10000);
  recorder.recordTurn({ nonOfficerResidenceMs: 40000 }, { turn: 4, simulatedSeconds: 600, completedAt: now - 1000 });
  result = await monitor.sample({ now, snapshot: recorder.snapshot() });
  assert.equal(result.metrics.nonOfficerResidenceMs.status, "available");
  assert.equal(result.latestTurn.ageMs, 1000);
  assert.throws(() => recorder.recordTurn({}, { turn: 1 }), /Turn context/);
  assert.throws(() => recorder.recordTurn({}, { turn: 1, simulatedSeconds: -1 }), /Turn context/);
});
test("HTTP instrumentation counts UTF8 and buffer body bytes without content or header capture", async t => {
  const recorder = R.createRecorder();
  const server = http.createServer(async (req, res) => {
    R.instrumentHTTP(req, res, recorder);
    let bytes = 0;
    for await (const chunk of req) bytes += chunk.length;
    assert.equal(bytes, 6);
    res.write("é");
    res.end(Buffer.from("done"));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}`, { method: "POST", body: "秘密" });
  assert.equal(await response.text(), "édone");
  const snapshot = recorder.snapshot();
  assert.equal(snapshot.metrics.httpRequestBytes, 6);
  assert.equal(snapshot.metrics.httpResponseBytes, 6);
  assert.equal(snapshot.metrics.localHttpTotalBytes, 12);
  assert.equal(JSON.stringify(snapshot).includes("秘密"), false);
});
test("recorder failures alert/coalesce/recover without changing the caller's outcome", t => {
  const writes = [];
  t.mock.method(fsSync, "writeSync", (_fd, line) => { writes.push(JSON.parse(line)); return line.length; });
  let broken = true;
  const recorder = { recordTurn() { if (broken) throw Object.assign(new Error("sensitive"), { code: "EACCES" }); } };
  assert.equal(R.recordSafely(recorder, "recordTurn", {}), false);
  assert.equal(R.recordSafely(recorder, "recordTurn", {}), false);
  assert.equal(writes.length, 1);
  broken = false;
  assert.equal(R.recordSafely(recorder, "recordTurn", {}), true);
  assert.equal(writes[1].severity, "healthy");
  broken = true; R.recordSafely(recorder, "recordTurn", {});
  assert.equal(writes.length, 3);
  assert.equal(JSON.stringify(writes).includes("sensitive"), false);
});
test("operator sink failures are retained in bounded status and cannot break committed callers", t => {
  t.mock.method(fsSync, "writeSync", () => { throw Object.assign(new Error("closed"), { code: "EPIPE" }); });
  const recorder = { recordTurn() { throw Object.assign(new Error("bad"), { code: "RESOURCE_METRIC" }); } };
  assert.doesNotThrow(() => R.recordSafely(recorder, "recordTurn", {}));
  assert.deepEqual(R.instrumentationStatus(recorder), { status: "error",
    failures: [{ method: "recordTurn", code: "RESOURCE_METRIC" }, { method: "operatorOutput", code: "EPIPE" }], incompleteCounters: [] });
});
test("HTTP recorder failures do not alter response delivery", async t => {
  t.mock.method(fsSync, "writeSync", () => 0);
  const recorder = { httpResponse() { throw new Error("counter failed"); }, httpRequest() { throw new Error("counter failed"); } };
  const server = http.createServer(async (req, res) => {
    R.instrumentHTTP(req, res, recorder);
    for await (const chunk of req) assert.equal(chunk.toString(), "input");
    res.end("committed");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}`, { method: "POST", body: "input" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "committed");
});
test("game-server exposes metrics only to its operator object, no new HTTP endpoint", async t => {
  const { createGameServer } = require("../game-server.cjs");
  const dir = await workspace(t);
  const server = createGameServer({ devFlags: { metrics: true }, logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/resources`);
  assert.equal(response.status, 404);
  const body = await response.text();
  assert.equal(server.resourceMetrics.snapshot().metrics.httpResponseBytes, Buffer.byteLength(body));
  assert.equal(body.includes("rss"), false);
  assert.equal(server.resourceMonitor, null, "library hosts do not start an exporter unless requested");
});
test("future host exports real HTTP activity, coalesces repeated breaches and cleans up its unref timer/lock", async t => {
  const { createGameServer } = require("../game-server.cjs");
  const events = [];
  t.mock.method(fsSync, "writeSync", (_fd, line) => { events.push(JSON.parse(line)); return line.length; });
  const dir = await workspace(t), out = path.join(dir, "operator-resources", "test-host");
  await fs.writeFile(path.join(dir, "evidence.json"), "{}");
  const profile = { version: 1, profile: "http-test", rules: { localHttpTotalBytes: {
    scope: "generated application bodies", unit: "bytes", normal: 0, warning: 0, critical: 1, action: "Inspect polling."
  } } };
  const recorder = R.createRecorder();
  const server = createGameServer({ devFlags: { metrics: true }, logDir: dir, resourceRecorder: recorder, resourceOutputDir: out, resourceProfile: profile });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    if (server.listening) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await server.resourceMonitorClosed;
  });
  await server.resourceMonitor.start();
  assert.equal(server.resourceMonitor.status().timerReferenced, false);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/not-a-metrics-endpoint`);
  const text = await response.text();
  assert.equal(response.status, 404);
  const one = server.resourceMonitor.sample(), two = server.resourceMonitor.sample();
  assert.equal(one, two, "concurrent requests join one serialized sampling/write operation");
  let result = await one;
  assert.equal(result.states.localHttpTotalBytes.level, "critical");
  const exported = await R.readBoundedJSON(path.join(out, "metrics.json"));
  assert.equal(exported.metrics.httpResponseBytes, Buffer.byteLength(text));
  assert.equal(exported.pid, process.pid);
  assert.equal(result.inventory.bytes, 2, "operator telemetry does not recursively inflate archive retention");
  result = await server.resourceMonitor.sample();
  assert.equal(result.alerts.length, 0);
  const lines = (await fs.readFile(path.join(out, "alerts.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(lines.filter(row => row.severity === "critical").length, 1);
  assert.equal(events.filter(row => row.severity === "critical").length, 1);
  const status = await R.readBoundedJSON(path.join(out, "status.json"));
  assert.equal(status.metrics.httpResponseBytes.value, Buffer.byteLength(text));
  await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
  await server.resourceMonitorClosed;
  assert.equal(server.resourceMonitor.status().phase, "closed");
  assert.equal(server.resourceMonitor.status().timerActive, false);
  assert.equal((await fs.readdir(out)).includes("monitor.lock"), false);
  assert.equal(await server.resourceMonitor.sample(), null);
});
test("operator export errors are explicit/coalesced, recover safely, and do not fail HTTP requests", async t => {
  const { createGameServer } = require("../game-server.cjs");
  const events = [];
  t.mock.method(fsSync, "writeSync", (_fd, line) => { events.push(JSON.parse(line)); return line.length; });
  const dir = await workspace(t), out = path.join(dir, "operator-resources");
  await fs.writeFile(out, "not a directory");
  const server = createGameServer({ devFlags: { metrics: true }, logDir: dir, resourceOutputDir: out, resourceProfile: sampleProfile });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await server.resourceMonitorClosed;
  });
  assert.equal(await server.resourceMonitor.start(), null);
  await server.resourceMonitor.sample();
  assert.equal(server.resourceMonitor.status().phase, "error");
  assert.equal(events.filter(row => row.type === "resource-export" && row.severity === "warning").length, 1);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/not-found`);
  assert.equal(response.status, 404);
  await response.text();
  await fs.unlink(out);
  const recovered = await server.resourceMonitor.sample();
  assert.ok(recovered);
  assert.equal(server.resourceMonitor.status().phase, "running");
  assert.equal(events.filter(row => row.type === "resource-export" && row.severity === "healthy").length, 1);
  assert.equal((await R.readBoundedJSON(path.join(out, "metrics.json"))).metrics.httpResponseBytes > 0, true);
});
test("operator close drains in-flight export and prevents scheduled work after close", async t => {
  t.mock.method(fsSync, "writeSync", () => 0);
  const dir = await workspace(t), out = path.join(dir, "operator");
  let resolveSample, entered, calls = 0, cleared = 0, scheduled = 0;
  const waiting = new Promise(resolve => { entered = resolve; });
  const operator = R.createOperatorMonitor({ recorder: R.createRecorder(), logDir: dir, outputDir: out,
    setTimer: () => { scheduled++; return { unref() {} }; }, clearTimer: () => { cleared++; },
    monitorFactory: () => ({
      sample: () => { calls++; entered(); return new Promise(resolve => { resolveSample = resolve; }); },
      state: () => ({ version: 1 })
    })
  });
  const started = operator.start();
  await waiting;
  const closing = operator.close();
  resolveSample({ at: new Date().toISOString(), alerts: [] });
  await Promise.all([started, closing]);
  assert.equal(calls, 1);
  assert.equal(scheduled, 0);
  assert.equal(cleared, 0);
  assert.equal((await fs.readdir(out)).includes("monitor.lock"), false);
});
test("bounded JSON and rotated logs retain fixed file counts and private modes", async t => {
  const dir = await workspace(t);
  const filename = path.join(dir, "alerts.jsonl");
  const rows = Array.from({ length: 100 }, (_, n) => ({ n, note: "x".repeat(300) }));
  await R.appendRotated(filename, rows, { maxBytes: 1024, files: 3 });
  const names = await fs.readdir(dir);
  assert.equal(names.length, 3);
  for (const name of names) {
    const stat = await fs.stat(path.join(dir, name));
    assert.ok(stat.size <= 1024);
    assert.equal(stat.mode & 0o077, 0);
  }
  assert.ok((await fs.readFile(filename, "utf8")).includes('"n":99'));
  await R.writePrivateJSON(path.join(dir, "state.json"), { valid: true });
  assert.deepEqual(await R.readBoundedJSON(path.join(dir, "state.json")), { valid: true });
  await assert.rejects(R.readBoundedJSON(filename, 1), /bounded/);
  await assert.rejects(R.appendRotated(filename, [{ text: "x".repeat(2000) }], { maxBytes: 1024 }), /exceeds/);
  await assert.rejects(R.writePrivateJSON(path.join(dir, "oversized.json"), { data: "x".repeat(262144) }), /limit/);
  await fs.writeFile(path.join(dir, "bad.json"), "not json");
  await assert.rejects(R.readBoundedJSON(path.join(dir, "bad.json")), SyntaxError);
});
test("CLI rejects unknown/invalid configuration and malformed bounded input clearly", async t => {
  const dir = await workspace(t);
  for (const args of [["--invalid"], ["--watch", "--pid", "1", "--log-dir", "."],
    ["--pid", "-1", "--log-dir", "."], ["--pid", "1", "--log-dir", ".", "--interval-ms", "0"]]) {
    const result = spawnSync(process.execPath, ["resource-monitor.cjs", ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /RESOURCE_CONFIG/);
  }
  const invalid = path.join(dir, "bad.json"); await fs.writeFile(invalid, "{}");
  const result = spawnSync(process.execPath, ["resource-monitor.cjs", "--pid", String(process.pid),
    "--log-dir", dir, "--profile", invalid], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RESOURCE_CONFIG/);
});
test("server and monitor help document dev-metrics export, workload context and bounded files", () => {
  const server = spawnSync(process.execPath, ["game-server.cjs", "--help"], { encoding: "utf8" });
  assert.equal(server.status, 0, server.stderr);
  // Operator resource export is a developer metric: off by default, enabled by --dev-metrics.
  for (const option of ["--dev-metrics", "CBEAMS_RESOURCE_OUTPUT_DIR", "CBEAMS_RESOURCE_PROFILE", "CBEAMS_LOG_DIR"])
    assert.ok(server.stdout.includes(option), option);
  assert.match(server.stdout, /developer flags default off/);
  const monitor = spawnSync(process.execPath, ["resource-monitor.cjs", "--help"], { encoding: "utf8" });
  assert.equal(monitor.status, 0);
  assert.match(monitor.stdout, /simulatedSeconds/);
  assert.match(monitor.stdout, /256KiB/);
  assert.match(monitor.stdout, /3x1MiB/);
});
test("CLI new-alert exit is opt-in and persistent state suppresses identical restart alerts", async t => {
  const dir = await workspace(t), out = path.join(dir, "operator");
  const profile = path.join(dir, "profile.json");
  await fs.writeFile(profile, JSON.stringify({ ...sampleProfile, rules: {
    rssBytes: { ...sampleProfile.rules.rssBytes, normal: 0, warning: 0, critical: 1 }
  } }));
  const args = ["resource-monitor.cjs", "--pid", String(process.pid), "--log-dir", dir,
    "--out", out, "--profile", profile, "--once", "--exit-on-new-alert"];
  const run = () => spawnSync(process.execPath, args, { encoding: "utf8" });
  const first = run();
  assert.equal(first.status, 2, first.stderr);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).alerts.length, 0);
  const events = (await fs.readFile(path.join(out, "alerts.jsonl"), "utf8")).trim().split("\n");
  assert.equal(events.length, 1);
  assert.equal(JSON.parse(events[0]).severity, "critical");
  assert.equal((await fs.readdir(out)).includes("monitor.lock"), false);
  const state = await R.readBoundedJSON(path.join(out, "state.json"));
  assert.ok(JSON.stringify(state).length < 5000);
});
