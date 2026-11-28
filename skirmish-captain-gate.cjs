"use strict";
const path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, readJSON } = require("./durable-store.cjs");
const sides = ["a", "b"], reason = "captain_orders_missing";
const BRIEFING_LIMIT = 4000;
const debriefBriefing = "The operator stopped this experiment for an early captain-orders review. " +
  "Describe your own experience with captains before the stop. " +
  "What did you intend your captains to do? Did you set captain orders, and why or why not? " +
  "If you set orders, describe that experience too. What, if anything, was confusing, slow, " +
  "untrustworthy or missing in the tools, schemas, errors or rules? What did you try, and what happened? " +
  "What would have made issuing good captain orders easy? Use examples from your own play; " +
  "mark anything you did not experience as unknown.";
// Experiment-specific briefing disclosed to both players when the gate is enabled.
const playerConstraint = "Experimental constraint (captain-orders test): this experiment evaluates captain standing orders. " +
  "Before your first planning seal, install real captain orders (text orders, a preset, responses or a watch) " +
  "on at least one hull: use the preset action in orders, or open_program_editor for authored programs. Explicit hold (mode:'hold', even with responses) or the captain default does not count; " +
  "otherwise the operator stops the game after that seal for a debrief.";
function briefingComposition(existing = "") {
  if (typeof existing !== "string")
    throw Object.assign(new Error("briefing must be a string."), { code: "MATCH_CONFIGURATION" });
  const alreadyIncluded = existing.includes(playerConstraint);
  const separatorChars = !alreadyIncluded && existing ? 1 : 0;
  const constraintChars = alreadyIncluded ? 0 : playerConstraint.length;
  return { text: alreadyIncluded ? existing : [existing, playerConstraint].filter(Boolean).join("\n"),
    constraintChars, separatorChars };
}
function briefing(existing = "") {
  const { text } = briefingComposition(existing);
  if (text.length > BRIEFING_LIMIT)
    throw Object.assign(new Error("Captain-orders constraint and mission briefing must fit within 4000 characters."),
      { code: "MATCH_CONFIGURATION" });
  return text;
}
function questions(existing = "") {
  if (typeof existing !== "string")
    throw Object.assign(new Error("debriefBriefing must be a string."), { code: "MATCH_CONFIGURATION" });
  const text = existing.includes(debriefBriefing) ? existing : [existing, debriefBriefing].filter(Boolean).join("\n");
  if (text.length > 4000)
    throw Object.assign(new Error("Captain gate debrief questions and debriefBriefing must fit within 4000 characters."),
      { code: "MATCH_CONFIGURATION" });
  return text;
}
function classifications(program) {
  if (!program || typeof program !== "object") return ["default"];
  if (program.mode === "hold") return ["hold"];
  const Orders = require("./captain-orders.js");
  // Canonical texts of the default, deterministic presets and reflex-only programs are not authored prose.
  const canonical = [Orders.defaultOrders, Orders.reflexOrders, ...Object.values(Orders.presetOrders)].map(text => text.trim());
  const kinds = [
    ["text", typeof program.orders === "string" && !!program.orders.trim() && !canonical.includes(program.orders.trim())],
    ["preset", typeof program.preset === "string" && !!program.preset.trim()],
    ["responses", Array.isArray(program.responses) && program.responses.length > 0],
    ["watch", ["options", "wakeWhen", "verbs", "escalations"].some(key =>
      Array.isArray(program.watch?.[key]) && program.watch[key].length > 0)],
  ].filter(([, present]) => present).map(([kind]) => kind);
  return kinds.length ? kinds : ["default"];
}
function specified(program) {
  return !["hold", "default"].includes(classifications(program)[0]);
}
function classify(history) {
  const first = history.find(row => row.phase === "orders");
  if (!first) return { phase: "waiting", turn: null, sides: {} };
  const accepted = Object.fromEntries(sides.map(side =>
    [side, history.find(row => row.phase === "orders" && row.turn === first.turn && row.side === side)]));
  const result = {};
  for (const side of sides) {
    const row = accepted[side];
    if (!row) continue;
    // At the first planning boundary, retained programs are the default. These
    // are durable validated inputs: group members had surviving owned hardware
    // when sealed. Never inspect a controller's draft or its coverage preview.
    const programs = new Map([...(row.command.continue || []), ...(row.command.hold || [])].map(id => [id, null]));
    for (const group of row.command.groups || [])
      for (const id of group.shipIds) programs.set(id, group.captain);
    const hulls = [...programs.keys()].sort().map(shipId => ({ shipId,
      classifications: classifications(programs.get(shipId)), passed: specified(programs.get(shipId)) }));
    const shipIds = hulls.filter(hull => hull.passed).map(hull => hull.shipId);
    result[side] = { passed: shipIds.length > 0, shipIds, hulls,
      receiptHash: crypto.createHash("sha256").update(JSON.stringify({ turn: row.turn, command: row.command })).digest("hex") };
  }
  const both = sides.every(side => accepted[side]), failingSides = sides.filter(side => result[side]?.passed === false);
  return { phase: !both ? "waiting" : failingSides.length ? "failed" : "passed",
    turn: first.turn, sides: result, ...(both && failingSides.length ? { reason, failingSides, status: "unfinished" } : {}) };
}
async function install(server, { dir, logDir, readMatch = require("./match-storage.cjs").readMatch }) {
  const filename = path.join(dir, "captain-gate.json");
  let state = await readJSON(filename, true), pending = Promise.resolve();
  async function inspect() {
    if (state?.version === 2 && ["passed", "failed", "error"].includes(state.phase)) return state;
    const run = await readJSON(path.join(dir, "run.json"), true);
    if (!run?.matchId) return state;
    const saved = await readMatch(path.join(logDir, "matches", run.matchId + ".json"));
    if (saved.id !== run.matchId || saved.initialState)
      throw Object.assign(new Error("Captain gate requires this run's original deployment archive."),
        { code: "CAPTAIN_GATE_ARCHIVE" });
    const next = { version: 2, matchId: run.matchId, requireCaptainOrders: true, ...classify(saved.history) };
    if (JSON.stringify(next) !== JSON.stringify(state)) {
      state = next; await atomicJSON(filename, state);
    }
    return state;
  }
  const handlers = server.listeners("request");
  if (handlers.length !== 1) throw new Error("Captain gate requires one owned HTTP handler.");
  const handle = handlers[0];
  server.removeListener("request", handle);
  server.on("request", (req, res) => {
    const route = req.url.match(/^\/api\/system\/matches\/([a-f0-9-]{36})(?:\/([a-z]+))?(?:\?.*)?$/);
    if (!route || state?.version === 2 && state.phase === "passed") return handle(req, res);
    // Serialize only this early HTTP admission seam. The ordinary host still
    // owns validation, durable acceptance and asynchronous execution/draining.
    const job = pending.then(async () => {
      await inspect();
      if (["failed", "error"].includes(state?.phase) && route[1] === state.matchId && !["receipt", "history"].includes(route[2])) {
        const token = req.headers.authorization?.replace(/^Bearer /, "");
        const credentials = await Promise.all(sides.map(side => readJSON(path.join(dir, `${side}-credential.json`))));
        const authorized = credentials.some(c => c.matchId === state.matchId && token === c.token);
        res.writeHead(authorized ? 409 : 403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(JSON.stringify(authorized ? { code: "MATCH_STOPPED", error: "Gameplay stopped; this match is unfinished.",
          recovery: "Use the offline same-session debrief." } : { error: "Wrong player credential." }));
      }
      await handle(req, res);
      if (req.method === "POST" && route[2] === "orders" && res.statusCode === 200) await inspect();
    });
    pending = job.catch(async error => {
      // An accepted mutation stays accepted even if operator publication fails.
      state = { version: 2, matchId: state?.matchId ?? route[1], phase: "error", code: error.code || "CAPTAIN_GATE_FAILED" };
      await atomicJSON(filename, state);
      if (!res.headersSent) { res.writeHead(503, { "Content-Type": "application/json" }); res.end('{"code":"CAPTAIN_GATE_FAILED"}'); }
    });
  });
  await inspect();
  return { async close() { await pending; } };
}
module.exports = { reason, debriefBriefing, playerConstraint, BRIEFING_LIMIT, briefingComposition, briefing,
  questions, specified, classify, install };
