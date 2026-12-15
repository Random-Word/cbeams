"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const C = require("./captain-model.js");
const Commands = require("./play-commands.js");
const Orders = require("./captain-orders.js");
const Fleet = require("./fleet-intelligence.js");
const { runBoundedJob } = require("./bounded-compile-job.cjs");
const { cloneJSON: clone } = require("./json-snapshot.js");
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (code, message) => Object.assign(new Error(message), { code, status: 400 });
const recovery = "Validate this draft again to read compilation progress; use a deterministic preset or edit the orders after failure. Nothing is installed until you seal.";
function assertReady(command, capabilities) {
  if (!capabilities || !Array.isArray(command?.groups)) return;
  const issues = command.groups.flatMap(group => {
    const p = group?.captain;
    if (!Orders.needsCompile(p)) return [];
    return (Array.isArray(group.shipIds) ? group.shipIds : []).map(shipId => ({ shipId, path: "captain",
      code: capabilities.conversation ? "CAPTAIN_COMPILATION_REQUIRED" : "CAPTAIN_COMPILE_UNAVAILABLE",
      message: capabilities.conversation ? "Compile and validate this prose program before sealing." : "No prose compiler is configured for this match.",
      recovery: capabilities.conversation ? "Use set_captain_orders then validate_draft, or POST /compile and validate its exact returned program." :
        "Use preset:'evade-and-shield' without prose, retain installed orders, or explicitly set mode:'hold'." }));
  });
  if (issues.length) throw Object.assign(fail("INVALID_COMMAND", issues[0].message), { issues });
}

const contextFields = ["flight", "systems", "moduleMissions", "resetModuleMissions"];
const contextSchema = Commands.object(Object.fromEntries(contextFields.map(key => [key, Commands[key]])));
function receiverPacket(observation, shipId, program, context) {
  const source = observation.own.find(s => s.id === shipId && s.alive);
  if (!source) throw fail("CAPTAIN_COMPILE_SHIP", "Choose a surviving own hull at this planning boundary.");
  if (context !== undefined) {
    Commands.validate(context, contextSchema, "context");
    const owned = new Set(source.inventory.map(m => m.id));
    if (Object.keys(context.moduleMissions || {}).some(id => !owned.has(id)))
      throw fail("CAPTAIN_COMPILE_CONTEXT", "Draft module missions must belong to this hull.");
  }
  const own = clone(source), intelligence = Fleet.snapshot(own);
  delete own.serial;
  for (const m of own.inventory) { delete m.serial; delete m.overdriveExposure; }
  const contacts = new Map((observation.contacts || []).filter(c => c.ownerId === shipId).map(c => [c.id, clone(c)]));
  for (const c of intelligence.contacts || []) {
    const prior = contacts.get(c.id);
    if (!prior || (Fleet.observationEpoch(c) ?? -Infinity) >= (Fleet.observationEpoch(prior) ?? -Infinity))
      contacts.set(c.id, c);
  }
  const fleetDirective = context === undefined ? own.captain?.fleetDirective || { flight: own.flight, systems: own.systems, program } :
    Commands.effectiveCaptainDirective(own, { ...context, captain: program }, observation.time).directive;
  return { time: observation.time, own, contacts: [...contacts.values()], intelligence,
    standingOrders: clone(C.executableProgram(program)), actions: [], hpLoss: 0, events: ["orders"],
    captainTask: { compile: true, planning: true, availableAt: observation.time },
    fleetDirective: { ...clone(fleetDirective), program: clone(program) },
    bodies: clone(observation.bodies || []),
    public: clone({ rules: observation.rules, flightFields: observation.flightFields,
      layerScales: require("./system-model.js").Space.SCALES, gateways: observation.gateways || [],
      publicRelicSites: observation.publicRelicSites || [] }),
    knowledge: "Own hull, commander intent, public bodies and evidence delivered to this receiver only. Planning compilation issues no physical orders." };
}
function compilerTools(packet) {
  return { validate: async orders => {
    if (Object.keys(orders).some(key => key !== "captain"))
      throw fail("CAPTAIN_COMPILE_ACTUATION", "Planning compilation can only stage a standing program.");
    C.authorize({ kind: "propose", orders }, packet);
    C.validateProgram(orders.captain);
    C.validateDoctrines(orders.captain, packet);
    return { valid: true };
  } };
}
function createPlanningCompiler({ logDir, strategy, timeoutMs = 150000, write = require("./durable-store.cjs").atomicJSON } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000)
    throw new TypeError("Planning compilation needs a finite budget of at most 180000 ms.");
  const jobs = new Map(), admissions = new Map();
  let closed = false;
  async function read(file) {
    try { return JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; return null; }
  }
  const status = job => ({ id: job.id, shipId: job.shipId, status: job.status,
    startedAt: job.startedAt, deadline: job.deadline, remainingMs: Math.max(0, job.deadline - Date.now()),
    ...(job.program ? { program: clone(job.program), counts: { reflexes: job.program.responses.length,
      options: job.program.watch?.options?.length || 0, wakes: job.program.watch?.wakeWhen?.length || 0 } } : {}),
    ...(job.error ? { error: job.error } : {}),
    fallback: "Installed flight, systems and reflexes remain unchanged; pending or failed prose cannot seal.",
    recovery });
  const execution = {
    async request({ matchId, observation, shipId, program, context, matchStrategy = strategy }) {
      if (closed) throw fail("CAPTAIN_COMPILE_CLOSED", "Planning compiler is closing.");
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(matchId) ||
          observation.phase !== "planning" || observation.submitted || observation.resolving || observation.operatorPaused)
        throw fail("CAPTAIN_COMPILE_BOUNDARY", "Compilation requires the current unsealed planning boundary.");
      C.validateProgram(program);
      if (!matchStrategy?.capabilities?.conversation || typeof matchStrategy.decide !== "function")
        return { shipId, status: "failed", error: { code: "CAPTAIN_COMPILE_UNAVAILABLE" }, recovery,
          fallback: "No captain provider is configured. Keep installed orders or choose a deterministic preset." };
      const packet = receiverPacket(observation, shipId, program, context);
      const id = digest({ matchId, side: observation.side, turn: observation.turn, shipId, policyHash: C.policyHash(program), context,
        boundaryRevision: context === undefined ? undefined : observation.boundaryRevision });
      const key = `${matchId}:${observation.side}:${shipId}`, prior = jobs.get(key);
      if (prior?.id === id) return status(prior);
      if (!prior && jobs.size >= 256) {
        const old = [...jobs].find(([, job]) => job.status !== "compiling" && !job.invocationPending);
        if (old) jobs.delete(old[0]);
        else throw fail("CAPTAIN_COMPILE_CAPACITY", "Planning compilation capacity reached; use a deterministic preset.");
      }
      const dir = path.join(logDir, "captain-planning", matchId, observation.side), file = path.join(dir, id + ".complete.json");
      const retained = await read(file);
      if (retained) {
        if (retained.id !== id || retained.shipId !== shipId || retained.policyHash !== C.policyHash(program) ||
            !["compiled", "failed"].includes(retained.status))
          throw fail("CAPTAIN_COMPILE_RECORD", "The retained compilation does not match these exact orders.");
        if (retained.status === "compiled") C.validateProgram(retained.program);
        jobs.set(key, retained); return status(retained);
      }
      const start = Date.now(), job = { id, shipId, policyHash: C.policyHash(program), status: "compiling",
        startedAt: start, deadline: start + timeoutMs, stop: new AbortController() };
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const pendingFile = path.join(dir, id + ".pending.json");
      try {
        const handle = await fs.open(pendingFile, "wx", 0o600);
        try { await handle.writeFile(JSON.stringify({ id, shipId, startedAt: start, deadline: job.deadline })); await handle.sync(); }
        finally { await handle.close(); }
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const pending = await read(pendingFile);
        return { ...pending, status: Date.now() >= pending.deadline ? "failed" : "compiling",
          ...(Date.now() >= pending.deadline ? { error: { code: "CAPTAIN_COMPILE_INTERRUPTED" } } : {}),
          fallback: "Installed orders remain unchanged; an unfinished compilation cannot seal.", recovery };
      }
      prior?.stop?.abort();
      jobs.set(key, job);
      job.done = (async () => {
        try {
          const routing = {}, metadata = {};
          await runBoundedJob(job, { prior: prior?.invocation, timeoutMs,
            timeout: () => fail("CAPTAIN_COMPILE_TIMEOUT", "Planning compilation exceeded its deadline."),
            cancelled: () => fail("CAPTAIN_COMPILE_CANCELLED", "Planning compilation was superseded or stopped.") },
          signal => matchStrategy.decide(packet, { signal, timeoutMs, matchId, side: observation.side,
            recordRouting: value => Object.assign(routing, value),
            recordCaptainTiming() {},
            tools: compilerTools(packet),
            recordProviderMetadata: value => { if (value) Object.assign(metadata, value); } }),
          async result => {
            if (!result?.orders?.captain) throw fail("CAPTAIN_COMPILE_RESULT", "The compiler submitted no executable standing program.");
            if (Object.keys(result.orders).some(key => key !== "captain"))
              throw fail("CAPTAIN_COMPILE_ACTUATION", "Planning compilation cannot issue physical orders.");
            C.authorize(result, packet);
            const compiled = clone(result.orders.captain);
            C.validateProgram(compiled);
            C.validateDoctrines(compiled, packet);
            Orders.validateHardware(compiled, packet.own);
            compiled.compiled = { id, policyHash: C.policyHash(compiled) };
            const record = { id, shipId, policyHash: job.policyHash, startedAt: start, deadline: job.deadline,
              status: "compiled", program: compiled, result, routing, metadata };
            await write(file, record);
            Object.assign(job, record);
          });
        } catch (error) {
          const code = /^[A-Z0-9_]{1,64}$/.test(error.code || "") ? error.code : "CAPTAIN_COMPILE_FAILED";
          const record = { id, shipId, policyHash: job.policyHash, startedAt: start, deadline: job.deadline,
            status: "failed", error: { code } };
          try { await write(file, record); Object.assign(job, record); }
          catch { job.status = "failed"; job.error = { code: "CAPTAIN_COMPILE_STORAGE" }; }
        }
      })();
      return status(job);
    },
  };
  return {
    request(input) {
      if (closed) return Promise.reject(fail("CAPTAIN_COMPILE_CLOSED", "Planning compiler is closing."));
      const key = `${input.matchId}:${input.observation?.side}:${input.shipId}`;
      const attempt = (admissions.get(key) || Promise.resolve()).catch(() => {}).then(() => execution.request(input));
      admissions.set(key, attempt);
      return attempt.finally(() => { if (admissions.get(key) === attempt) admissions.delete(key); });
    },
    async close() {
      closed = true;
      await Promise.allSettled([...admissions.values()]);
      for (const job of jobs.values()) job.stop?.abort();
      await Promise.allSettled([...jobs.values()].map(job => job.done));
    },
  };
}
module.exports = { createPlanningCompiler, receiverPacket, compilerTools, assertReady };
