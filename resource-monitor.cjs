"use strict";
const { devFlags, setDevFlags } = require("./dev-flags.cjs");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { performance, PerformanceObserver } = require("node:perf_hooks");
const exec = promisify(execFile);
const defaults = require("./resource-budgets.json");
const fail = (code, message) => Object.assign(new Error(message), { code });
const unavailable = reason => ({ status: "unavailable", reason });
const available = value => ({ status: "available", value });
const nonnegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const safeError = error => /^[A-Z_0-9]+$/.test(String(error.code)) ? String(error.code) : "READ_FAILED";
const metricNames = new Set([...Object.keys(defaults.rules), "cpuUserMs", "cpuSystemMs", "cpuTotalMs",
  "gcDurationMs", "gcCount", "logicalWriteBytes", "physicalWriteBytes", "httpRequestBytes", "httpResponseBytes",
  "providerWireBytes", "devicePhysicalWriteBytes"]);
const recorderFailures = new WeakMap();
const incompleteCounters = new WeakMap();

function emitInstrumentation(recorder, row) {
  try {
    // Keep a broken stderr pipe catchable without installing global stream error handlers.
    fsSync.writeSync(2, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n");
    recorderFailures.get(recorder)?.delete("operatorOutput");
  } catch (error) {
    // A broken operator sink must not turn a committed game operation into a failure.
    recorderFailures.get(recorder)?.set("operatorOutput", safeError(error));
  }
}
function instrumentationStatus(recorder) {
  const failures = [...(recorderFailures.get(recorder) || [])].map(([method, code]) => ({ method, code }));
  const incomplete = [...(incompleteCounters.get(recorder) || [])];
  return { status: failures.length || incomplete.length ? "error" : "healthy", failures, incompleteCounters: incomplete };
}
function recordSafely(recorder, method, ...args) {
  if (!devFlags.metrics) return false;
  if (!["httpRequest", "httpResponse", "providerApplication", "recordTurn", "close"].includes(method))
    throw fail("RESOURCE_CONFIG", "Unsupported safe recorder method.");
  let failures = recorderFailures.get(recorder);
  if (!failures) { failures = new Map(); recorderFailures.set(recorder, failures); }
  try {
    recorder[method](...args);
    if (failures.has(method)) {
      failures.delete(method);
      emitInstrumentation(recorder, { type: "resource-instrumentation", severity: "healthy", method,
        recommendedAction: "Instrumentation recovered; continue monitoring." });
    }
    return true;
  } catch (error) {
    const code = safeError(error);
    if (["httpRequest", "httpResponse", "providerApplication"].includes(method)) {
      let incomplete = incompleteCounters.get(recorder);
      if (!incomplete) { incomplete = new Set(); incompleteCounters.set(recorder, incomplete); }
      incomplete.add(method);
    }
    if (failures.get(method) !== code) {
      failures.set(method, code);
      emitInstrumentation(recorder, { type: "resource-instrumentation", severity: "warning", method, code,
        recommendedAction: "Repair instrumentation; gameplay and already committed outcomes are unchanged." });
    }
    return false;
  }
}

function validateProfile(profile) {
  if (!profile || profile.version !== 1 || !profile.rules || typeof profile.rules !== "object" ||
      Array.isArray(profile.rules) || !Object.keys(profile.rules).length || Object.keys(profile.rules).length > 64)
    throw fail("RESOURCE_CONFIG", "Expected a version 1 resource profile with 1..64 rules.");
  for (const [name, rule] of Object.entries(profile.rules)) {
    if (!metricNames.has(name) || !rule || typeof rule !== "object" ||
        !["scope", "unit", "action"].every(key => typeof rule[key] === "string" && rule[key].length > 0 && rule[key].length <= 512) ||
        !["normal", "warning", "critical"].every(key => nonnegative(rule[key])) ||
        rule.direction !== undefined && !["low", "high"].includes(rule.direction) ||
        (rule.direction === "low" ? rule.normal < rule.warning || rule.warning < rule.critical :
          rule.normal > rule.warning || rule.warning > rule.critical))
      throw fail("RESOURCE_CONFIG", `Invalid resource rule: ${name}.`);
  }
  return profile;
}

function createRecorder({ observeGC = false } = {}) {
  if (!devFlags.metrics) return null;
  const identity = crypto.randomUUID();
  const counters = { requestBytes: 0, responseBytes: 0, providerBytes: null };
  let turn = {}, latestTurn, gcCount = 0, gcDurationMs = 0, observer;
  if (observeGC) {
    observer = new PerformanceObserver(list => {
      if (!devFlags.metrics) return;
      for (const entry of list.getEntries()) { gcCount++; gcDurationMs += entry.duration; }
    });
    observer.observe({ entryTypes: ["gc"] });
  }
  function add(key, bytes) {
    if (!devFlags.metrics) return;
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw fail("RESOURCE_METRIC", "Byte increments must be nonnegative safe integers.");
    const next = (counters[key] ?? 0) + bytes;
    if (!Number.isSafeInteger(next)) throw fail("RESOURCE_METRIC", "Resource counter exhausted its safe integer range.");
    counters[key] = next;
  }
  const recorder = {
    httpRequest: bytes => add("requestBytes", bytes),
    httpResponse: bytes => add("responseBytes", bytes),
    providerApplication: bytes => add("providerBytes", bytes),
    recordTurn(values, context) {
      if (!devFlags.metrics) return;
      const keys = ["nonOfficerResidenceMs", "logicalWriteBytes", "incrementalRecordingBytes", "archiveGrowthBytes", "physicalWriteBytes"];
      if (!values || typeof values !== "object" || Array.isArray(values) ||
          Object.keys(values).some(key => !keys.includes(key)) ||
          Object.values(values).some(value => !nonnegative(value)))
        throw fail("RESOURCE_METRIC", "Turn metrics must contain only measured, finite, nonnegative supported values.");
      if (context !== undefined && (!context || Object.keys(context).some(key =>
        !["turn", "simulatedSeconds", "completedAt", "matchId"].includes(key)) ||
        !Number.isSafeInteger(context.turn) || context.turn < 0 || !nonnegative(context.simulatedSeconds) ||
        context.completedAt !== undefined && !nonnegative(context.completedAt) ||
        context.matchId !== undefined && (typeof context.matchId !== "string" || !/^[a-f0-9-]{36}$/.test(context.matchId))))
        throw fail("RESOURCE_METRIC", "Turn context requires a nonnegative integer turn and actual simulatedSeconds.");
      turn = { ...values };
      latestTurn = { status: context ? "available" : "unscoped", completedAt: context?.completedAt ?? Date.now(),
        ...(context ? { turn: context.turn, simulatedSeconds: context.simulatedSeconds,
          ...(context.matchId === undefined ? {} : { matchId: context.matchId }) } : {}), metrics: turn };
    },
    snapshot() {
      if (!devFlags.metrics) return null;
      const memory = process.memoryUsage(), cpu = process.cpuUsage();
      return { version: 1, pid: process.pid, identity, at: Date.now(), instrumentation: instrumentationStatus(recorder),
        ...(latestTurn ? { latestTurn: { ...latestTurn, metrics: { ...turn } } } : {}), metrics: {
        heapUsedBytes: memory.heapUsed, cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000,
        ...(observeGC ? { gcCount, gcDurationMs } : {}),
        httpRequestBytes: counters.requestBytes, httpResponseBytes: counters.responseBytes,
        localHttpTotalBytes: counters.requestBytes + counters.responseBytes,
        ...(counters.providerBytes === null ? {} : { providerApplicationTotalBytes: counters.providerBytes }),
        ...turn,
        ...(turn.incrementalRecordingBytes > 0 && turn.logicalWriteBytes !== undefined ?
          { writeAmplification: turn.logicalWriteBytes / turn.incrementalRecordingBytes } : {})
      } };
    },
    close() { observer?.disconnect(); }
  };
  return recorder;
}

function bodyBytes(chunk, encoding) {
  return typeof chunk === "string" ? Buffer.byteLength(chunk, typeof encoding === "string" ? encoding : undefined) :
    ArrayBuffer.isView(chunk) ? chunk.byteLength : 0;
}
function instrumentHTTP(req, res, recorder) {
  if (!devFlags.metrics) return;
  // Counting push preserves unread/rejected request behavior; adding a data listener would consume the stream.
  const push = req.push;
  req.push = function (chunk, encoding) {
    if (chunk !== null) recordSafely(recorder, "httpRequest", bodyBytes(chunk, encoding));
    return push.call(this, chunk, encoding);
  };
  const write = res.write, end = res.end;
  let insideEnd = false;
  res.write = function (chunk, encoding, callback) {
    if (!insideEnd) recordSafely(recorder, "httpResponse", bodyBytes(chunk, encoding));
    return write.call(this, chunk, encoding, callback);
  };
  res.end = function (chunk, encoding, callback) {
    recordSafely(recorder, "httpResponse", bodyBytes(chunk, encoding));
    insideEnd = true;
    try { return end.call(this, chunk, encoding, callback); }
    finally { insideEnd = false; }
  };
}

function parseCPU(text) {
  const match = text.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) throw fail("PROCESS_FORMAT", "Unsupported ps CPU-time format.");
  return ((Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 +
    Number(match[3]) * 60 + Number(match[4])) * 1000);
}
async function readProcess(pid, { platform = process.platform, run = exec, kill = process.kill } = {}) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw fail("RESOURCE_CONFIG", "PID must be a positive integer.");
  if (!["darwin", "linux"].includes(platform)) return { status: "unsupported", reason: "PLATFORM_UNSUPPORTED" };
  try {
    const { stdout } = await run("ps", ["-p", String(pid), "-o", "pid=,rss=,time=,lstart="],
      { timeout: 3000, maxBuffer: 4096, env: { ...process.env, LC_ALL: "C" } });
    const match = stdout.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match || Number(match[1]) !== pid) throw fail("PROCESS_FORMAT", "Unsupported ps output.");
    const startedAt = Date.parse(match[4]);
    if (!nonnegative(startedAt)) throw fail("PROCESS_FORMAT", "Unsupported ps start-time format.");
    return { status: "available", identity: crypto.createHash("sha256").update(`${pid}:${match[4]}`).digest("hex"), startedAt,
      rssBytes: Number(match[2]) * 1024, cpuTotalMs: parseCPU(match[3]) };
  } catch (error) {
    if (error.code === 1 && !String(error.stderr || "").trim()) {
      try { kill(pid, 0); } catch (probe) {
        if (probe.code === "ESRCH") return { status: "gone", reason: "PID_DISAPPEARED" };
        return { status: "error", reason: safeError(probe) };
      }
    }
    return { status: "error", reason: safeError(error) };
  }
}

async function readCapacity(dir, io = fs) {
  try {
    const stat = await io.statfs(dir);
    const availableBytes = Number(stat.bavail) * Number(stat.bsize), total = Number(stat.blocks) * Number(stat.bsize);
    if (!nonnegative(availableBytes) || !nonnegative(total) || !total) throw fail("DISK_FORMAT", "Invalid filesystem capacity.");
    return { status: "available", availableBytes, availablePercent: availableBytes / total * 100 };
  } catch (error) { return { status: "error", reason: safeError(error) }; }
}

async function inventory(dir, { maxEntries = 100000, maxMs = 2000, excludePaths = [], io = fs,
  clock = performance.now.bind(performance) } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 1000000 || !nonnegative(maxMs) || !maxMs)
    throw fail("RESOURCE_CONFIG", "Inventory limits must be positive and bounded.");
  if (!Array.isArray(excludePaths) || excludePaths.length > 64 || excludePaths.some(p => typeof p !== "string" || !p))
    throw fail("RESOURCE_CONFIG", "Inventory exclusions must be up to 64 paths.");
  const excluded = new Set(excludePaths.map(p => path.resolve(p)));
  const started = clock(), pending = [dir]; let bytes = 0, entries = 0;
  try {
    while (pending.length) {
      if (clock() - started >= maxMs) return { status: "partial", reason: "INVENTORY_TIME_LIMIT", entries, lowerBoundBytes: bytes };
      const next = pending.pop();
      if (excluded.has(path.resolve(next))) continue;
      const handle = await io.opendir(next);
      for await (const entry of handle) {
        if (++entries > maxEntries || clock() - started >= maxMs)
          return { status: "partial", reason: "INVENTORY_LIMIT", entries: Math.min(entries, maxEntries), lowerBoundBytes: bytes };
        const filename = path.join(handle.path, entry.name);
        if (excluded.has(path.resolve(filename))) continue;
        if (entry.isDirectory()) pending.push(filename);
        else if (entry.isFile()) {
          const stat = await io.lstat(filename);
          if (stat.isFile()) bytes += stat.size;
        }
      }
    }
    return { status: "available", bytes, entries };
  } catch (error) { return { status: "error", reason: safeError(error), entries, lowerBoundBytes: bytes }; }
}

function evaluate(metrics, previous = {}, profile = defaults, now = Date.now()) {
  validateProfile(profile);
  const states = {}, alerts = [];
  for (const [name, rule] of Object.entries(profile.rules)) {
    const metric = metrics[name] || unavailable("NOT_INSTRUMENTED");
    let level = metric.status === "available" ? "healthy" : metric.status;
    if (level === "healthy") {
      if (!nonnegative(metric.value)) throw fail("RESOURCE_METRIC", `Invalid metric: ${name}.`);
      const breach = threshold => rule.direction === "low" ? metric.value < threshold : metric.value > threshold;
      if (breach(rule.critical)) level = "critical";
      else if (breach(rule.warning)) level = "warning";
    }
    const changed = previous[name]?.level !== level || previous[name]?.reason !== metric.reason;
    const current = { level, ...(metric.reason ? { reason: metric.reason } : {}),
      ...(metric.status === "available" ? { value: metric.value, aboveNormal: rule.direction === "low" ?
        metric.value < rule.normal : metric.value > rule.normal } : {}) };
    states[name] = current;
    if (changed) alerts.push({ at: new Date(now).toISOString(), type: "resource-state", metric: name,
      severity: level, previous: previous[name]?.level || null, current: current.value ?? null,
      threshold: level === "warning" || level === "critical" ? rule[level] : null,
      unit: rule.unit, scope: rule.scope, kind: rule.kind || "advisory-target",
      reason: metric.reason || null, recommendedAction: level === "healthy" ? "Recovered or within target; continue monitoring." :
        level === "warning" || level === "critical" ? rule.action : "Restore instrumentation/permissions; unknown is not zero." });
  }
  return { states, alerts };
}

function validateSnapshot(value, pid, now) {
  if (!value || value.version !== 1 || value.pid !== pid || typeof value.identity !== "string" ||
      value.identity.length > 128 || !value.identity.length || !nonnegative(value.at) ||
      Math.abs(now - value.at) > 120000 || !value.metrics || typeof value.metrics !== "object" ||
      Array.isArray(value.metrics) || Object.keys(value.metrics).length > metricNames.size)
    throw fail("RESOURCE_SNAPSHOT", "Invalid, stale or wrong-PID resource snapshot.");
  for (const [name, number] of Object.entries(value.metrics))
    if (!metricNames.has(name) || !nonnegative(number)) throw fail("RESOURCE_SNAPSHOT", "Unsupported resource snapshot metric.");
  if (value.instrumentation !== undefined && (!value.instrumentation ||
      !["healthy", "error"].includes(value.instrumentation.status) || !Array.isArray(value.instrumentation.failures) ||
      value.instrumentation.failures.length > 6 || value.instrumentation.failures.some(row =>
        !row || !["httpRequest", "httpResponse", "providerApplication", "recordTurn", "close", "operatorOutput"].includes(row.method) ||
        typeof row.code !== "string" || row.code.length > 64 || !/^[A-Z_0-9]+$/.test(row.code)) ||
      value.instrumentation.incompleteCounters !== undefined &&
        (!Array.isArray(value.instrumentation.incompleteCounters) || value.instrumentation.incompleteCounters.length > 3 ||
          value.instrumentation.incompleteCounters.some(method => !["httpRequest", "httpResponse", "providerApplication"].includes(method)))))
    throw fail("RESOURCE_SNAPSHOT", "Invalid instrumentation status.");
  const latest = value.latestTurn;
  if (latest !== undefined && (!latest || !["available", "unscoped"].includes(latest.status) ||
      Object.keys(latest).some(key => !["status", "completedAt", "turn", "simulatedSeconds", "matchId", "metrics"].includes(key)) ||
      latest.matchId !== undefined && (typeof latest.matchId !== "string" || !/^[a-f0-9-]{36}$/.test(latest.matchId)) ||
      !nonnegative(latest.completedAt) || latest.completedAt > now + 1000 ||
      latest.status === "available" && (!Number.isSafeInteger(latest.turn) || latest.turn < 0 || !nonnegative(latest.simulatedSeconds)) ||
      !latest.metrics || typeof latest.metrics !== "object" || Array.isArray(latest.metrics) ||
      Object.entries(latest.metrics).some(([key, number]) => !["nonOfficerResidenceMs", "logicalWriteBytes",
        "incrementalRecordingBytes", "archiveGrowthBytes", "physicalWriteBytes"].includes(key) || !nonnegative(number))))
    throw fail("RESOURCE_SNAPSHOT", "Invalid completed-turn context.");
  return value;
}

function createMonitor({ pid, pids = [], logDir, profile = defaults, state = {}, processReader = readProcess,
  capacityReader = readCapacity, inventoryReader = inventory, inventoryIntervalMs = 300000, excludePaths = [] } = {}) {
  if (!devFlags.metrics) return null;
  validateProfile(profile);
  if (!Number.isSafeInteger(pid) || pid < 1 || !logDir || typeof logDir !== "string" ||
      !Array.isArray(pids) || pids.length > 64 || pids.some(p => !Number.isSafeInteger(p) || p < 1) ||
      !Number.isSafeInteger(inventoryIntervalMs) || inventoryIntervalMs < 30000)
    throw fail("RESOURCE_CONFIG", "Supply a PID, log directory, up to 64 additional PIDs and inventory interval >=30 seconds.");
  if (!Array.isArray(excludePaths) || excludePaths.length > 63 || excludePaths.some(p => typeof p !== "string" || !p))
    throw fail("RESOURCE_CONFIG", "Supply at most 63 additional inventory exclusions.");
  const exclusions = [...new Set([path.resolve(logDir, "operator-resources"), ...excludePaths.map(p => path.resolve(p))])];
  const ids = [...new Set([pid, ...pids])];
  const configId = crypto.createHash("sha256").update(JSON.stringify([pid, ids, path.resolve(logDir), profile, exclusions])).digest("hex");
  if (!state || state.version !== 1 || state.configId !== configId) state = { version: 1, configId, states: {} };
  state.expectedProcesses ||= {};
  return {
    async sample({ now = Date.now(), snapshot } = {}) {
      if (!devFlags.metrics) return null;
      const processes = await Promise.all(ids.map(async id => {
        const measured = await processReader(id);
        if (measured.status === "available") {
          if (state.expectedProcesses[id] && state.expectedProcesses[id] !== measured.identity)
            return { pid: id, status: "identity-changed", reason: "PID_REUSED" };
          state.expectedProcesses[id] = measured.identity;
        }
        return { pid: id, ...measured };
      }));
      const host = processes[0], capacity = await capacityReader(logDir);
      if (!state.inventory || now - state.inventoryAt >= inventoryIntervalMs) {
        state.inventory = await inventoryReader(logDir, { excludePaths: exclusions }); state.inventoryAt = now;
      }
      const metrics = Object.fromEntries([...metricNames].map(name => [name, unavailable("NOT_INSTRUMENTED")]));
      const hostOK = host.status === "available";
      metrics.rssBytes = hostOK ? available(host.rssBytes) : { status: host.status, reason: host.reason };
      metrics.cpuTotalMs = hostOK ? available(host.cpuTotalMs) : { status: host.status, reason: host.reason };
      metrics.associatedRssBytes = pids.length && processes.every(p => p.status === "available") ?
        available(processes.reduce((sum, p) => sum + p.rssBytes, 0)) : unavailable(pids.length ? "REGISTERED_PID_UNAVAILABLE" : "ASSOCIATED_PIDS_NOT_REGISTERED");
      if (capacity.status === "available") {
        metrics.diskAvailableBytes = available(capacity.availableBytes);
        metrics.diskAvailablePercent = available(capacity.availablePercent);
      } else {
        metrics.diskAvailableBytes = metrics.diskAvailablePercent = { status: capacity.status, reason: capacity.reason };
      }
      metrics.retainedBytes = state.inventory.status === "available" ? available(state.inventory.bytes) :
        { status: state.inventory.status, reason: state.inventory.reason };
      let snapshotIdentity = null, instrumentation = unavailable("NOT_INSTRUMENTED"), latestTurn = unavailable("NOT_RECORDED");
      if (snapshot !== undefined) {
        try {
          const valid = validateSnapshot(snapshot, pid, now); snapshotIdentity = valid.identity;
          if (!hostOK || valid.at < (host.startedAt || 0)) throw fail("RESOURCE_SNAPSHOT", "Cannot bind snapshot to this process.");
          instrumentation = valid.instrumentation || unavailable("STATUS_NOT_EXPORTED");
          if (valid.latestTurn) latestTurn = { ...valid.latestTurn, ageMs: Math.max(0, now - valid.latestTurn.completedAt) };
          for (const [name, value] of Object.entries(valid.metrics)) {
            if (!["rssBytes", "cpuTotalMs", "associatedRssBytes", "diskAvailableBytes", "diskAvailablePercent",
              "retainedBytes", "rssGrowthBytesPerMinute", "heapGrowthBytesPerMinute", "retainedGrowthBytesPerMinute",
              "localHttpBytesPerSecond", "providerApplicationBytesPerSecond", "providerWireBytes", "devicePhysicalWriteBytes"].includes(name))
              metrics[name] = available(value);
          }
          if (metrics.nonOfficerResidenceMs.status === "available" &&
              (latestTurn.status !== "available" || latestTurn.simulatedSeconds !== 600))
            metrics.nonOfficerResidenceMs = { status: "not-applicable", reason: latestTurn.status !== "available" ?
              "COMPLETED_TURN_CONTEXT_UNAVAILABLE" : "WINDOW_DURATION_NOT_600_SECONDS",
            measuredValue: metrics.nonOfficerResidenceMs.value };
          const affected = {
            httpRequest: ["httpRequestBytes", "localHttpTotalBytes"],
            httpResponse: ["httpResponseBytes", "localHttpTotalBytes"],
            providerApplication: ["providerApplicationTotalBytes"],
            recordTurn: ["nonOfficerResidenceMs", "logicalWriteBytes", "incrementalRecordingBytes", "archiveGrowthBytes", "physicalWriteBytes", "writeAmplification"]
          };
          for (const failure of valid.instrumentation?.failures || [])
            for (const name of affected[failure.method] || []) metrics[name] = { status: "error", reason: failure.code };
          for (const method of valid.instrumentation?.incompleteCounters || [])
            for (const name of affected[method]) metrics[name] = { status: "error", reason: "COUNTER_INCOMPLETE" };
        } catch (error) {
          instrumentation = { status: "error", reason: safeError(error) };
          for (const name of ["heapUsedBytes", "localHttpTotalBytes", "providerApplicationTotalBytes", "nonOfficerResidenceMs"])
            metrics[name] = { status: "error", reason: safeError(error) };
        }
      }
      const old = state.last, same = old && hostOK && old.identity === host.identity;
      const elapsed = old ? now - old.at : 0;
      if (same && elapsed >= 30000) {
        metrics.rssGrowthBytesPerMinute = available(Math.max(0, host.rssBytes - old.rssBytes) * 60000 / elapsed);
        if (snapshotIdentity && snapshotIdentity === old.snapshotIdentity &&
            metrics.heapUsedBytes.status === "available" && nonnegative(old.heapUsedBytes))
          metrics.heapGrowthBytesPerMinute = available(Math.max(0, metrics.heapUsedBytes.value - old.heapUsedBytes) * 60000 / elapsed);
      } else metrics.rssGrowthBytesPerMinute = unavailable(host.reason ||
        (!same && old ? "PROCESS_IDENTITY_CHANGED" : "GROWTH_REQUIRES_30_SECONDS"));
      for (const [rate, total] of [["localHttpBytesPerSecond", "localHttpTotalBytes"],
        ["providerApplicationBytesPerSecond", "providerApplicationTotalBytes"]]) {
        if (same && elapsed > 0 && snapshotIdentity && snapshotIdentity === old.snapshotIdentity &&
            metrics[total].status === "available" && nonnegative(old[total]) && metrics[total].value >= old[total])
          metrics[rate] = available((metrics[total].value - old[total]) * 1000 / elapsed);
      }
      if (state.inventory.status === "available") {
        const prior = state.lastInventory;
        if (prior && state.inventoryAt > prior.at)
          metrics.retainedGrowthBytesPerMinute = available(Math.max(0, state.inventory.bytes - prior.bytes) * 60000 / (state.inventoryAt - prior.at));
        else if (prior?.growth !== undefined) metrics.retainedGrowthBytesPerMinute = available(prior.growth);
        state.lastInventory = { at: state.inventoryAt, bytes: state.inventory.bytes,
          ...(metrics.retainedGrowthBytesPerMinute.status === "available" ? { growth: metrics.retainedGrowthBytesPerMinute.value } : {}) };
      }
      if (old && hostOK && old.identity !== host.identity) state.states = {};
      const result = evaluate(metrics, state.states, profile, now);
      state.states = result.states;
      state.last = { at: now, identity: host.identity || null, rssBytes: host.rssBytes ?? null, snapshotIdentity,
        ...Object.fromEntries(["localHttpTotalBytes", "providerApplicationTotalBytes", "heapUsedBytes"]
          .filter(name => metrics[name].status === "available").map(name => [name, metrics[name].value])) };
      return { version: 1, at: new Date(now).toISOString(), profile: profile.profile, instrumentation, latestTurn,
        policy: "advisory-only", processes, capacity, inventory: { ...state.inventory, at: state.inventoryAt,
          exclusions: "standard operator-resources subtree and configured operator-output paths" },
        metrics, ...result };
    },
    state: () => state
  };
}

async function readBoundedJSON(filename, maxBytes = 262144) {
  const handle = await fs.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw fail("RESOURCE_FILE_LIMIT", "Resource JSON must be a bounded regular file.");
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) throw fail("RESOURCE_FILE_LIMIT", "Resource JSON exceeded the byte limit.");
    return JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"));
  } finally { await handle.close(); }
}
async function writePrivateJSON(filename, value) {
  const bytes = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(bytes) > 262144) throw fail("RESOURCE_FILE_LIMIT", "Resource status exceeded the byte limit.");
  const next = `${filename}.next`;
  await fs.writeFile(next, bytes, { mode: 0o600, flag: "w" });
  await fs.rename(next, filename);
}
async function appendRotated(filename, rows, { maxBytes = 1048576, files = 3 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > 16777216 ||
      !Number.isSafeInteger(files) || files < 1 || files > 10)
    throw fail("RESOURCE_CONFIG", "Rotation requires 1 KiB..16 MiB files and 1..10 retained files.");
  for (const row of rows) {
    const line = JSON.stringify(row) + "\n", bytes = Buffer.byteLength(line);
    if (bytes > maxBytes) throw fail("RESOURCE_FILE_LIMIT", "One resource event exceeds the rotation limit.");
    let size = 0;
    try { size = (await fs.stat(filename)).size; } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (size + bytes > maxBytes) {
      if (files === 1) await fs.unlink(filename);
      else {
        for (let i = files - 2; i >= 0; i--) {
          try { await fs.rename(i ? `${filename}.${i}` : filename, `${filename}.${i + 1}`); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
      }
    }
    await fs.appendFile(filename, line, { mode: 0o600 });
  }
}

function createOperatorMonitor({ recorder, logDir, outputDir, profile = defaults, intervalMs = 30000,
  setTimer = setTimeout, clearTimer = clearTimeout, monitorFactory = createMonitor } = {}) {
  if (!devFlags.metrics) return null;
  if (!recorder || typeof recorder.snapshot !== "function" || typeof logDir !== "string" || !logDir ||
      typeof outputDir !== "string" || !outputDir || !Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 3600000)
    throw fail("RESOURCE_CONFIG", "Operator export requires a recorder, log/output directories and bounded cadence.");
  const root = path.resolve(logDir), out = path.resolve(outputDir), relative = path.relative(out, root);
  if (!relative || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    throw fail("RESOURCE_CONFIG", "Operator output cannot contain the monitored log directory.");
  let monitor, release, inFlight, timer, startPromise, closePromise, closed = false, started = false;
  let lastError = null, stderrError = null, lastSampleAt = null;
  const pending = new Map();
  function emit(row) {
    try { fsSync.writeSync(2, JSON.stringify(row) + "\n"); stderrError = null; }
    catch (error) { stderrError = safeError(error); }
  }
  function report(error) {
    const code = safeError(error);
    if (lastError !== code) emit({ at: new Date().toISOString(), type: "resource-export", severity: "warning",
      code, scope: "local operator resource exporter only",
      recommendedAction: "Repair resource output/configuration; game outcomes and server availability are unchanged." });
    lastError = code;
  }
  async function initialize() {
    if (monitor) return;
    await fs.mkdir(out, { recursive: true, mode: 0o700 });
    if (!release) {
      const filename = path.join(out, "monitor.lock"), handle = await fs.open(filename, "wx", 0o600);
      release = async () => { await handle.close(); await fs.unlink(filename); };
      await handle.writeFile(JSON.stringify({ pid: process.pid }));
    }
    let state = {};
    try { state = await readBoundedJSON(path.join(out, "state.json")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    monitor = monitorFactory({ pid: process.pid, logDir: root, profile, state, excludePaths: [out] });
  }
  function sample() {
    if (closed || !devFlags.metrics) return Promise.resolve(null);
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        await initialize();
        const snapshot = recorder.snapshot(), result = await monitor.sample({ snapshot });
        result.operatorExport = { status: stderrError ? "error" : "healthy", stderrError,
          intervalMs, scope: "process-wide latest sample; latestTurn is one historical completed window, not an aggregate" };
        for (const event of result.alerts) pending.set(event.metric, event);
        const recovered = lastError ? { at: new Date().toISOString(), type: "resource-export", severity: "healthy",
          previousCode: lastError, scope: "local operator resource exporter only",
          recommendedAction: "Operator export recovered; continue monitoring." } : null;
        await writePrivateJSON(path.join(out, "metrics.json"), snapshot);
        await writePrivateJSON(path.join(out, "status.json"), result);
        await appendRotated(path.join(out, "alerts.jsonl"), [...pending.values(), ...(recovered ? [recovered] : [])]);
        await writePrivateJSON(path.join(out, "state.json"), monitor.state());
        for (const event of pending.values()) emit(event);
        if (recovered) emit(recovered);
        pending.clear(); lastError = null; lastSampleAt = result.at;
        return result;
      } catch (error) {
        report(error);
        return null;
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }
  function schedule() {
    if (closed || !devFlags.metrics || !started || timer) return;
    try {
      timer = setTimer(async () => { timer = null; await sample(); schedule(); }, intervalMs);
      timer.unref?.();
    } catch (error) { report(error); }
  }
  return {
    start() {
      if (closed) return Promise.resolve(null);
      if (!startPromise) { started = true; startPromise = sample().then(result => { schedule(); return result; }); }
      return startPromise;
    },
    sample,
    status: () => ({ phase: closed ? "closed" : lastError || stderrError ? "error" : started ? "running" : "idle",
      lastError, stderrError, lastSampleAt, inFlight: Boolean(inFlight), timerActive: Boolean(timer),
      timerReferenced: timer?.hasRef?.() ?? null }),
    close() {
      if (!closePromise) {
        closed = true;
        if (timer) { clearTimer(timer); timer = null; }
        closePromise = (async () => {
          await inFlight;
          if (release) {
            try { await release(); } catch (error) { report(error); }
            release = null;
          }
        })();
      }
      return closePromise;
    }
  };
}

async function main(argv) {
  setDevFlags({ metrics: true });
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (["--once", "--watch", "--exit-on-new-alert", "--help"].includes(key)) {
      if (Object.hasOwn(options, key)) throw fail("RESOURCE_CONFIG", "Duplicate resource CLI option.");
      options[key] = true;
    } else if (["--pid", "--pids", "--log-dir", "--out", "--profile", "--metrics", "--interval-ms"].includes(key) &&
        argv[i + 1] && !argv[i + 1].startsWith("--") && !Object.hasOwn(options, key)) options[key] = argv[++i];
    else throw fail("RESOURCE_CONFIG", "Unknown, duplicate or incomplete resource CLI option.");
  }
  if (options["--help"]) {
    console.log("node resource-monitor.cjs --pid N --log-dir DIR [--pids N,N] [--once | --watch] [--out DIR] [--profile JSON] [--metrics JSON] [--interval-ms 30000] [--exit-on-new-alert]\nRead-only sampling; --out writes bounded private operator status/state and rotating JSONL alerts. --watch and --exit-on-new-alert require --out. New warning/critical exits 2 only with --exit-on-new-alert; games are never changed. Monitor configuration/errors or a disappeared/reused/unsupported host PID exit 1, not an experiment failure. Reused registered PIDs are not silently reattached; review them and use a new output directory. Default samples: 30s; bounded log inventory: 100000 entries/2s every 5min. Inventory excludes operator-resources and the configured output path, not match archives. Files: each metrics/status/state JSON <=256KiB; alerts <=3x1MiB. Standard game-server.cjs exports metrics.json automatically under <logDir>/operator-resources/<pid>; --metrics reads that file, with a separate --out directory if watching. Library createGameServer({resourceOutputDir}) is opt-in. See node game-server.cjs --help for environment overrides. No HTTP metrics endpoint exists. Turn hooks: recordSafely(recorder, 'recordTurn', measuredValues, {turn, simulatedSeconds, completedAt}); simulatedSeconds is actual elapsed simulation time, completedAt is epoch milliseconds (defaults to record time). Aggregate the complete measured turn first; each call replaces it. Latest completed values retain their epoch/age and scope; the 600s timing target is not applicable to short or unscoped windows. Provider/wire data is unavailable unless explicitly instrumented. GC counters require createRecorder({observeGC:true}). Stale monitor.lock requires operator review; never remove another live monitor's lock.");
    return;
  }
  if (options["--once"] && options["--watch"] ||
      (options["--watch"] || options["--exit-on-new-alert"]) && !options["--out"])
    throw fail("RESOURCE_CONFIG", "Choose once or watch; watch/exit-on-new-alert require a persistent --out directory.");
  const interval = Number(options["--interval-ms"] || 30000);
  if (!Number.isSafeInteger(interval) || interval < 1000 || interval > 3600000)
    throw fail("RESOURCE_CONFIG", "Sample interval must be 1000..3600000 ms.");
  const out = options["--out"] && path.resolve(options["--out"]);
  let state = {}, release;
  if (out) {
    await fs.mkdir(out, { recursive: true, mode: 0o700 });
    // A single writer owns coalescing state and rotation. Stale locks require explicit operator review.
    const filename = path.join(out, "monitor.lock");
    const handle = await fs.open(filename, "wx", 0o600);
    release = async () => { await handle.close(); await fs.unlink(filename); };
    await handle.writeFile(JSON.stringify({ pid: process.pid }));
  }
  let stopped = false;
  const stop = () => { stopped = true; };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    if (out) {
      try { state = await readBoundedJSON(path.join(out, "state.json")); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const profile = options["--profile"] ? await readBoundedJSON(options["--profile"]) : defaults;
    const monitor = createMonitor({ pid: Number(options["--pid"]), logDir: options["--log-dir"], profile, state,
      pids: options["--pids"] ? options["--pids"].split(",").map(Number) : [], excludePaths: out ? [out] : [] });
    do {
      let snapshot;
      if (options["--metrics"]) snapshot = await readBoundedJSON(options["--metrics"]);
      const result = await monitor.sample({ snapshot });
      if (out) {
        await writePrivateJSON(path.join(out, "status.json"), result);
        await appendRotated(path.join(out, "alerts.jsonl"), result.alerts);
        await writePrivateJSON(path.join(out, "state.json"), monitor.state());
      }
      for (const alert of result.alerts) process.stderr.write(JSON.stringify(alert) + "\n");
      if (!options["--watch"] || result.alerts.length) process.stdout.write(JSON.stringify(result) + "\n");
      if (options["--exit-on-new-alert"] && result.alerts.some(a => ["warning", "critical"].includes(a.severity))) {
        process.exitCode = 2; break;
      }
      if (["gone", "unsupported", "identity-changed"].includes(result.processes[0].status)) { process.exitCode = 1; break; }
      if (!options["--watch"] || stopped) break;
      await new Promise(resolve => {
        const timer = setTimeout(done, interval);
        function done() { clearTimeout(timer); process.removeListener("SIGINT", done); process.removeListener("SIGTERM", done); resolve(); }
        process.once("SIGINT", done); process.once("SIGTERM", done);
      });
    } while (!stopped);
  } finally {
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
    await release?.();
  }
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ type: "resource-monitor-error", code: safeError(error),
    recommendedAction: "Check configuration, permissions and bounded operator files; no game was changed." }));
  process.exitCode = 1;
});
module.exports = { defaults, validateProfile, createRecorder, recordSafely, instrumentationStatus, instrumentHTTP, readProcess, readCapacity,
  inventory, evaluate, validateSnapshot, createMonitor, readBoundedJSON, writePrivateJSON, appendRotated, createOperatorMonitor, main };
