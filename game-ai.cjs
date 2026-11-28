"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const roles = ["attacker", "defender"];
const terminal = phase => ["complete", "failed", "cancelled"].includes(phase);
const { cloneJSON: clone } = require("./json-snapshot.js");
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const object = value => value && typeof value === "object" && !Array.isArray(value);
const CLI_USAGE = `cbeams AI player controls
  node game-ai.cjs help [--url http://127.0.0.1:8788]
  node game-ai.cjs create --out <new-private-directory> [--input options.json]
  node game-ai.cjs observe --player <credential.json>
  node game-ai.cjs plan|orders|validate|preview|intercept|cancel --player <credential.json> [--input file.json|-]
Set CBEAMS_URL or --url for help/create. Player credentials retain their server URL.
validate input requires phase: "planning" or "orders". Plan input contains a complete deployment;
orders input contains partial system patches. Omitted plan/orders input accepts existing orders.
Start an AI-capable server with: PORT=8788 node game-server.cjs`;

function starter(game, scenarioId, role, seed) {
  const plan = clone(game.createPlan(scenarioId, role));
  const ids = new Map(plan.ships.map((s, i) => [s.id, `${role}-${i + 1}`]));
  plan.seed = seed;
  for (const ship of plan.ships) {
    ship.id = ids.get(ship.id);
    ship.carrierId = ids.get(ship.carrierId) || null;
    for (const part of Object.values(ship.orders)) {
      if (part.targetId) part.targetId = ids.get(part.targetId);
      if (part.signalTargetId && part.signalTargetId !== "self") part.signalTargetId = ids.get(part.signalTargetId);
    }
  }
  return plan;
}
function patchOrders(view, patch = {}) {
  if (!object(patch)) throw fail("orders must be an object keyed by your vessel IDs.");
  const orders = Object.fromEntries(view.own.map(s => [s.id, clone(s.orders)]));
  for (const [id, update] of Object.entries(patch)) {
    if (!Object.hasOwn(orders, id) || !object(update)) throw fail("Orders may only address your own vessels.");
    for (const [system, fields] of Object.entries(update)) {
      if (!Object.hasOwn(orders[id], system) || !object(fields)) throw fail("Unknown system or invalid system patch.");
      const extra = system === "sensor" ? ["groups", "schedule", "policy", "focusWidth"] : system === "deceiver" ? ["groups", "schedule"] : [];
      const allowed = new Set([...Object.keys(orders[id][system]), ...extra]);
      for (const key of Object.keys(fields)) if (!allowed.has(key) || ["__proto__", "constructor", "prototype"].includes(key))
        throw fail(`Unknown ${system} field: ${key}`);
      if (fields.schedule !== undefined && (!object(fields.schedule) || Object.keys(fields.schedule).some(k => !["period", "duty", "phase"].includes(k))))
        throw fail("schedule must contain only period, duty and phase.");
      orders[id][system] = { ...orders[id][system], ...clone(fields) };
      if (fields.schedule) orders[id][system].schedule = { period: 2, duty: 1, phase: 0, ...view.own.find(s => s.id === id).orders[system].schedule, ...fields.schedule };
    }
  }
  return orders;
}
function protocol(game) {
  return {
    protocolVersion: 1, description: "Private, simultaneous, two-phase modular space tactics. No model SDK required.", cliUsage: CLI_USAGE,
    commands: {
      create: 'POST /api/ai/matches {scenarioId, seed?, players?: {attacker:"external"|"builtin", defender:"external"|"builtin"}, labels?}. Requires local operator X-Cbeams-Token.',
      observe: "GET /api/ai/matches/:id with Authorization: Bearer <player token>. Only your plan, own hardware and delivered observations.",
      plan: "POST .../:id/plan {plan?: <full own deployment plan>, reason?}. Omit plan to accept your starter. Immutable once submitted.",
      orders: "POST .../:id/orders {orders?: {ownVesselId: {system: {changedField: value}}}, reason?}. Empty orders keep recon orders. Groups arrays replace whole groups.",
      validate: 'POST .../:id/validate {phase:"planning", plan} or {phase:"orders", orders}. Does not commit.',
      preview: "POST .../:id/preview {orders}. Own paths through t=120 (or central-body collision), with x/y/vx/vy/time at each point. Uses delivered tracks; not a simulation of enemy orders.",
      intercept: "POST .../:id/intercept {vesselId, contactId}. Returns a bounded fixed navigation burn using this vessel's delivered contact.",
      cancel: "POST .../:id/cancel {reason}. Abort an unexecuted match, e.g. unavailable opponent. No winner is awarded; repeated identical cancellation is idempotent.",
    },
    phases: ["planning: both deployments sealed", "recon: 0-8 s, weapons held", "orders: both main orders sealed", "resolving: 8-120 s", "complete"],
    concurrency: "Up to 16 live matches per server. Independent state; cooperative single-process physics, not unlimited CPU parallelism.",
    retries: "Identical plan/orders submissions are idempotent. Changed submissions after commitment return 409. Poll observe for the other player.",
    confidentiality: "No opponent deployment, submitted orders, contacts, health or true positions before completion. No omniscient search/simulation endpoint. Local filesystem/operator access remains trusted.",
    scenarios: game.scenarios, moduleCosts: game.MODULE_COSTS, modulePhysics: game.MODULE_PHYSICS,
    defaultOrders: game.defaultOrders(),
    orderEnums: {
      navigationMode: ["coast", "guided", "burn", "evasive"], sensorMode: ["auto", "fixed", "track", "off"],
      sensorPolicy: ["coverage", "precision", "pursuit"], deceptionEffect: ["none", "conceal", "displace", "jam"],
      shieldStrategy: ["steady", "cycle", "sync-open", "sync-closed"], shieldPriority: ["ignore", "prefer", "avoid"],
      laserPriority: ["time-to-impact", "nearest", "threat-utility"], launchPriority: ["first", "grouped", "larger"],
      laserFirePolicy: ["standard", "eliminate"],
    },
    groups: {
      sensor: { id: "watch", name: "Broad watch", moduleIds: ["defender-1:sensor-1"], mode: "fixed", heading: 0, width: 2 * Math.PI,
        active: false, targetId: null, policy: "coverage", focusWidth: 0.7, schedule: { period: 2, duty: 1, phase: 0 } },
      deceiver: { id: "cloak", name: "Conceal objective", moduleIds: ["defender-1:deceiver-1"], mode: "fixed", heading: 0,
        width: 2.5, targetId: null, effect: "conceal", signalTargetId: "self", schedule: { period: 2, duty: 1, phase: 0 } },
    },
    rules: [
      "Coordinates and velocity use game units; headings and widths are radians, zero is +x, positive is counterclockwise. Time is seconds.",
      "Each side has 14 points. Hulls are free but require functional hardware. At least one defender objective; losing any objective loses the encounter.",
      `Defender starting speed <=4, attacker <=7; runtime speed cap 18, light speed 80. Force per drive ${game.MODULE_PHYSICS.drive.maxForce}; acceleration is force/assembled mass (see modulePhysics).`,
      "Defenders deploy within 100 of the public fleet center; attackers 150-230 from arrival center within the public sector. No overlapping hulls or planet intersection.",
      "Burn duration starts at the phase boundary, not encounter zero. Power, heading and duration are independent; maximum duration 120.",
      "All passive bearings lack range. Active sensing or allied delayed ranged reports enable interception and lasers. Contact IDs belong to individual observers.",
      "Auto sensors focus on contacts; fixed sensors retain their chosen world arc. Separate groups can hold a broad watch and focused paint simultaneously.",
      "Shield arcs block your own outgoing lasers. Turn them off, face them away, or synchronize an open window. Sensors/deception currently pass through shields.",
      "Displacement alters observed bearing, not physical position. Deception arcs face observing opponents; signalTargetId names the allied vessel being protected.",
      "For conceal/displace, the enemy observer must lie inside the arc from the deceiver at signal emission, not the protected ally. You are not told whether an enemy has acquired a lock.",
      "Proximity trigger range 6; blast radius 12 plus hull overlap. Lasers destroying a warhead do not detonate it. No formation-wide blast damage.",
      "Reserve launch uses carrier standing orders; attached reserves have no independent delivered contact store until launch.",
      "Victory is evaluated at 120 seconds. Remaining armed attackers are reported; horizon survival is not proof of permanent escape.",
      "Observation/preview bounds describe display framing only, not physical walls. Ships may travel outside them.",
      "Deployment orders must be complete, even for systems not installed; copy the starter orders or the defaultOrders template. Only the orders command accepts partial patches.",
      "Mounted reserve launch/intercept preview is not implemented. Preview shows deployed vessels and includes mounted payload mass in carrier motion.",
    ],
  };
}

function createAIService({ logDir, captureBuild, atomicJSON }) {
  const entries = new Map(), loading = new Map();
  let creating = 0;
  const filename = id => path.join(logDir, "matches", id + ".json");
  async function load(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail("Invalid match ID.");
    if (entries.has(id)) return entries.get(id);
    if (loading.has(id)) return loading.get(id);
    const pending = (async () => {
      const saved = JSON.parse(await fs.readFile(filename(id), "utf8"));
      if (saved.schemaVersion !== 2 || saved.kind !== "ai-match") throw fail("Not an AI match.", 404);
      if (!terminal(saved.phase) && creating +
        [...entries.values()].filter(e => !terminal(e.saved.phase)).length >= 16)
        throw fail("The server already has 16 live AI matches.", 429);
      const game = require("./game-model.js");
      const entry = { saved, game, tail: Promise.resolve(), duel: null, views: saved.views || null };
      entries.set(id, entry);
      return entry;
    })();
    loading.set(id, pending);
    try { return await pending; } finally { loading.delete(id); }
  }
  const persist = entry => atomicJSON(filename(entry.saved.id), entry.saved);
  function authorize(entry, token) {
    const role = roles.find(role => entry.saved.auth[role] === hash(token || ""));
    if (!role) throw fail("Invalid player capability.", 403);
    return role;
  }
  function state(entry, role) {
    const s = entry.saved;
    return { protocolVersion: 1, matchId: s.id, buildId: s.buildId, scenarioId: s.scenarioId, role, phase: s.phase,
      deployment: entry.game.deploymentRules(s.scenarioId, role, s.seed),
      submitted: !!(s.phase === "planning" ? s.plans[role] : s.orders[role]),
      waitingFor: roles.filter(r => !(s.phase === "planning" ? s.plans[r] : s.orders[r])),
      plan: clone(s.plans[role] || s.starters[role]), observation: entry.views?.[role] || null,
      lockedOrders: s.orders[role] ? clone(s.orders[role]) : null,
      result: s.phase === "complete" ? { summary: s.summary, debrief: s.debrief } : null,
      cancellation: s.cancellation || null,
      error: s.error || null };
  }
  function validatePlan(entry, role, plan) {
    const s = entry.saved;
    if (!object(plan) || plan.role !== role || plan.scenarioId !== s.scenarioId || plan.seed !== s.seed)
      throw fail("Plan must retain your role and the match scenario/seed.");
    if (!Array.isArray(plan.ships) || plan.ships.some(b => typeof b.id !== "string" || !new RegExp(`^${role}-[a-zA-Z0-9_-]+$`).test(b.id)))
      throw fail(`Your vessel IDs must begin with '${role}-' and contain only letters, digits, hyphens or underscores.`);
    const validation = entry.game.validatePlan(plan);
    if (!validation.valid) throw fail(validation.errors.join("; "));
    return validation;
  }
  function validateOrders(entry, role, orders) {
    try { return entry.duel.validateOrders(role, orders); }
    catch (error) { throw fail(error.message); }
  }
  async function advance(entry) {
    const s = entry.saved;
    if (terminal(s.phase) || !roles.every(r => s.plans[r])) return;
    if (!entry.duel) {
      s.phase = "recon"; await persist(entry);
      entry.duel = await entry.game.beginDuel(s.plans);
      entry.views = Object.fromEntries(roles.map(role => [role, entry.duel.observe(role)]));
      s.phase = "orders";
      for (const role of roles.filter(r => s.players[r] === "builtin" && !s.orders[r])) {
        const orders = patchOrders(entry.views[role]);
        for (const ship of entry.views[role].own) if (ship.modules.laser && ship.modules.shield) orders[ship.id].shield.enabled = false;
        entry.duel.validateOrders(role, orders); s.orders[role] = orders;
      }
      await persist(entry);
    }
    if (!roles.every(r => s.orders[r])) return;
    s.phase = "resolving"; await persist(entry);
    const result = await entry.duel.resolve(s.orders);
    s.phase = "complete"; s.summary = result.summary; s.completedAt = new Date().toISOString();
    s.diagnosticsHash = hash(result.diagnostics);
    s.debrief = { shots: result.diagnostics.summary.shots, hits: result.diagnostics.summary.hits,
      outcomes: result.diagnostics.summary.bodyOutcomes,
      events: result.diagnostics.events.filter(e => ["kill", "blast", "module-destroyed", "payload-launched"].includes(e.type))
        .map(({ detail, ...event }) => event), plans: s.plans, orders: s.orders };
    s.views = entry.views = result.views;
    await persist(entry);
    entry.duel = null;
  }
  async function serialized(entry, operation) {
    const result = entry.tail.then(operation);
    // Rejections reach the caller; subsequent independent requests must still run.
    entry.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async function safeAdvance(entry) {
    try { await advance(entry); }
    catch (error) {
      entry.saved.phase = "failed"; entry.saved.error = error.message;
      await persist(entry);
      throw error;
    }
  }
  return {
    async help() { return protocol(require("./game-model.js")); },
    async create(body) {
      if (!object(body)) throw fail("Expected match options.");
      if (creating + [...entries.values()].filter(e => !terminal(e.saved.phase)).length >= 16)
        throw fail("The server already has 16 live AI matches.", 429);
      creating++;
      let reserved = true;
      try {
        const { id: buildId } = await captureBuild(), game = require("./game-model.js");
        const scenario = game.scenarios.find(s => s.id === (body.scenarioId || "crossing-watch"));
        if (!scenario) throw fail("Unknown scenario.");
        const seed = body.seed ?? scenario.seed, players = body.players || { attacker: "external", defender: "external" };
        if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295 || !object(players) ||
          roles.some(r => !["external", "builtin"].includes(players[r]))) throw fail("Invalid seed or player modes.");
        const id = crypto.randomUUID(), tokens = Object.fromEntries(roles.map(r => [r, crypto.randomBytes(32).toString("hex")]));
        const starters = Object.fromEntries(roles.map(r => [r, starter(game, scenario.id, r, seed)]));
        const saved = { schemaVersion: 2, kind: "ai-match", id, buildId, scenarioId: scenario.id, seed, players,
          labels: Object.fromEntries(roles.map(r => [r, String(body.labels?.[r] || players[r]).slice(0, 100)])),
          auth: Object.fromEntries(roles.map(r => [r, hash(tokens[r])])), createdAt: new Date().toISOString(),
          runtime: { serverNode: process.version }, phase: "planning", starters, plans: {}, orders: {}, submissions: {} };
        const entry = { saved, game, tail: Promise.resolve(), duel: null, views: null };
        for (const role of roles) {
          validatePlan(entry, role, starters[role]);
          if (players[role] === "builtin") saved.plans[role] = clone(starters[role]);
        }
        creating--; reserved = false;
        entries.set(id, entry);
        try {
          await fs.mkdir(path.dirname(filename(id)), { recursive: true, mode: 0o700 });
          await persist(entry);
        } catch (error) { entries.delete(id); throw error; }
        await safeAdvance(entry);
        for (const [oldId, old] of entries) if (entries.size > 64 && terminal(old.saved.phase)) entries.delete(oldId);
        return { matchId: id, buildId, logPath: filename(id), phase: saved.phase,
          players: Object.fromEntries(roles.map(r => [r, { role: r, token: tokens[r] }])) };
      } finally { if (reserved) creating--; }
    },
    async request(id, token, action, body = {}) {
      const entry = await load(id), role = authorize(entry, token);
      return serialized(entry, async () => {
        const s = entry.saved;
        if (!object(body)) throw fail("Expected a JSON object.");
        if (action === "observe") {
          if (!entry.duel && roles.every(r => s.plans[r])) await safeAdvance(entry);
          return state(entry, role);
        }
        if (action === "cancel") {
          if (s.phase === "cancelled" && s.cancellation.role === role && s.cancellation.reason === body.reason) return state(entry, role);
          if (!["planning", "orders"].includes(s.phase)) throw fail("Only an unexecuted match can be cancelled.", 409);
          if (typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 4000) throw fail("Cancellation requires a reason of 1-4000 characters.");
          const previous = clone(s);
          s.phase = "cancelled"; s.cancellation = { role, reason: body.reason, at: new Date().toISOString() };
          try { await persist(entry); } catch (error) { entry.saved = previous; throw error; }
          entry.duel = null;
          return state(entry, role);
        }
        if (s.players[role] !== "external") throw fail("This seat is controlled by the builtin player.", 409);
        const committing = ["plan", "orders"].includes(action), key = `${role}:${action}`, fingerprint = hash(body);
        if (committing && s.submissions[key]) {
          if (s.submissions[key].hash !== fingerprint) throw fail("This decision is already sealed.", 409);
          if (!entry.duel && roles.every(r => s.plans[r])) await safeAdvance(entry);
          return state(entry, role);
        }
        if (!["plan", "orders", "validate", "preview", "intercept"].includes(action)) throw fail("Unknown AI action.", 404);
        if (action === "validate" && !["planning", "orders"].includes(body.phase)) throw fail("Validation requires phase: 'planning' or 'orders'.");
        const planning = action === "plan" || action === "validate" && body.phase === "planning";
        if (s.phase !== (planning ? "planning" : "orders")) throw fail("Action does not match the current phase.", 409);
        if (s.phase === "orders" && !entry.duel) await safeAdvance(entry);
        if (action === "intercept") {
          try { return { navigation: entry.game.interceptBurn(entry.views[role], body.vesselId, body.contactId) }; }
          catch (error) { throw fail(error.message); }
        }
        const decision = planning ? clone(body.plan || s.starters[role]) : patchOrders(entry.views[role], body.orders);
        if (planning) validatePlan(entry, role, decision);
        else validateOrders(entry, role, decision);
        if (action === "validate") return { valid: true, [planning ? "plan" : "orders"]: decision };
        if (action === "preview") return entry.duel.previewOrders(role, decision);
        if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 4000)) throw fail("reason must be at most 4000 characters.");
        const previous = clone(s);
        s[planning ? "plans" : "orders"][role] = decision;
        s.submissions[key] = { hash: fingerprint, reason: body.reason || "", at: new Date().toISOString() };
        try { await persist(entry); } catch (error) { entry.saved = previous; throw error; }
        await safeAdvance(entry);
        return state(entry, role);
      });
    },
  };
}

async function cli(argv) {
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h") { console.log(CLI_USAGE); return; }
  const command = argv.shift(), flags = {};
  if (!["help", "create", "observe", "plan", "orders", "validate", "preview", "intercept", "cancel"].includes(command))
    throw new Error(`Unknown command: ${command}\n${CLI_USAGE}`);
  while (argv.length) {
    const flag = argv.shift();
    if (!["--player", "--input", "--out", "--url"].includes(flag) || !argv.length) throw new Error(`Expected --player, --input, --out or --url with a value.\n${CLI_USAGE}`);
    flags[flag.slice(2)] = argv.shift();
  }
  const url = flags.url || process.env.CBEAMS_URL || "http://127.0.0.1:8787";
  const player = flags.player ? JSON.parse(await fs.readFile(flags.player, "utf8")) : null;
  const origin = player?.url || url;
  let input = {};
  if (flags.input === "-") {
    let text = ""; for await (const chunk of process.stdin) text += chunk;
    input = JSON.parse(text);
  } else if (flags.input) input = JSON.parse(await fs.readFile(flags.input, "utf8"));
  const headers = { "Content-Type": "application/json" };
  let route = "/api/ai", method = "GET";
  if (command === "create") {
    if (!flags.out) throw new Error("create requires --out <private credential directory>.");
    await fs.mkdir(flags.out, { recursive: true, mode: 0o700 });
    for (const role of roles) {
      try { await fs.access(path.join(flags.out, role + ".json")); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      throw new Error("Credential output already exists; choose a new --out directory.");
    }
    const html = await (await fetch(origin + "/game.html")).text();
    const build = html.match(/window.CBEAMS_BUILD=(\{.*?\});/);
    if (!build) throw new Error("Could not obtain local operator authorization.");
    headers["X-Cbeams-Token"] = JSON.parse(build[1]).token;
    route += "/matches"; method = "POST";
  } else if (command !== "help") {
    if (!["observe", "plan", "orders", "validate", "preview", "intercept", "cancel"].includes(command) || !player) throw new Error("Player commands require --player <credential.json>.");
    headers.Authorization = `Bearer ${player.token}`;
    route += `/matches/${player.matchId}` + (command === "observe" ? "" : `/${command}`);
    if (command !== "observe") method = "POST";
  }
  const response = await fetch(origin + route, { method, headers, ...(method === "POST" ? { body: JSON.stringify(input) } : {}) });
  if (response.status === 404 && (command === "help" || command === "create"))
    throw new Error(`No AI API found at ${origin}. Use --url or CBEAMS_URL to select an AI-capable game server.\n${CLI_USAGE}`);
  const result = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${result.error}`);
  if (command === "create") {
    await fs.mkdir(flags.out, { recursive: true, mode: 0o700 });
    const paths = {};
    for (const role of roles) {
      paths[role] = path.resolve(flags.out, `${role}.json`);
      await fs.writeFile(paths[role], JSON.stringify({ url: origin, matchId: result.matchId, ...result.players[role] }) + "\n", { mode: 0o600, flag: "wx" });
    }
    result.players = paths;
  }
  console.log(JSON.stringify(result, null, 2));
}
if (require.main === module) cli(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { createAIService, protocol, patchOrders, hash };
