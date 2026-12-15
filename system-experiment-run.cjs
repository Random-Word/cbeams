"use strict";
const { setDevFlags } = require("./dev-flags.cjs");

function experimentTiming({ playMinutes = 60, debriefMinutes = 5 } = {}, now = Date.now()) {
  setDevFlags({ experiment: true });
  for (const [name, value] of Object.entries({ playMinutes, debriefMinutes }))
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer.`);
  const playEnd = now + playMinutes * 60000, debriefEnd = playEnd + debriefMinutes * 60000;
  if (!Number.isFinite(now) || !Number.isFinite(new Date(debriefEnd).getTime()))
    throw new Error("Experiment deadlines are outside the supported clock range.");
  return { playDeadline: new Date(playEnd).toISOString(), debriefDeadline: new Date(debriefEnd).toISOString() };
}

// AI experiments default to a 20 min planning bank with a 90 s increment. Ordinary matches stay untimed by default.
// An explicit planningClock (including null for untimed) is preserved.
function experimentMatchOptions(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("Match options must be an object.");
  return { automatedSides: ["a", "b"], ...options, ...(!Object.hasOwn(options, "planningClock") &&
    { planningClock: { ...require("./planning-clock.cjs").PRESETS.experiment } }) };
}

async function runIndependentMatches(games, { runPlayer, readStatus, stopPlayer, finishAbandoned, report }) {
  setDevFlags({ experiment: true });
  if (!Array.isArray(games) || games.some(g => typeof g?.matchId !== "string" || !g.matchId) ||
    new Set(games.map(g => g.matchId)).size !== games.length)
    throw new Error("Experiment games require distinct match IDs.");
  for (const callback of [runPlayer, readStatus, stopPlayer, finishAbandoned, report])
    if (typeof callback !== "function") throw new Error("All experiment lifecycle callbacks are required.");
  const stopping = new Map(), stopFailures = new Map(games.map(g => [g.matchId, []]));
  const stopMatch = (game, reason) => {
    if (!stopping.has(game.matchId)) stopping.set(game.matchId, (async () => {
      await report({ type: "match-stopping", matchId: game.matchId, reason });
      await Promise.all(["a", "b"].map(async side => {
        const state = await readStatus(game, side);
        if (state.state !== "playing") return;
        const result = await stopPlayer(game, side);
        if (result?.ok) return;
        const current = await readStatus(game, side);
        if (current.state !== "playing" &&
          ["PHASE_OR_DEADLINE_REJECTED", "HOST_STOPPED"].includes(result?.code)) return;
        const failure = { type: "stop-failed", matchId: game.matchId, side, code: result?.code ?? "UNKNOWN_STOP_FAILURE" };
        stopFailures.get(game.matchId).push(failure);
        await report(failure);
      }));
    })());
    return stopping.get(game.matchId);
  };
  const play = async (game, side) => {
    // Hard runtime/budget failures must propagate, not become an ordinary lost game.
    const result = await runPlayer(game, side);
    let state = await readStatus(game, side);
    const missingReflection = state.debriefStatus !== "complete";
    if (missingReflection || state.terminalReason !== "complete") {
      await stopMatch(game, missingReflection ? "player-context-ended-without-reflection" : state.terminalReason);
      if (missingReflection) {
        await finishAbandoned(game, side);
        state = await readStatus(game, side);
        if (state.debriefStatus !== "complete") await report({ type: "reflection-pending", matchId: game.matchId, side });
      }
    }
    return { matchId: game.matchId, side, result, state, playerResultMissing: result == null };
  };
  return Promise.all(games.map(async game => {
    const players = await Promise.all(["a", "b"].map(side => play(game, side)));
    return { matchId: game.matchId, players, lifecycleComplete: players.every(p => p.state.debriefStatus === "complete"),
      stopFailures: stopFailures.get(game.matchId) };
  }));
}

function retainedGames(games, replaceSlots) {
  if (!Array.isArray(replaceSlots) || !replaceSlots.length ||
    new Set(replaceSlots).size !== replaceSlots.length ||
    replaceSlots.some(slot => !Number.isInteger(slot) || !games.some(g => g.slot === slot)))
    throw new Error("Replacement requires distinct existing game slots.");
  return games.filter(game => !replaceSlots.includes(game.slot));
}

function officerPreflight(world, { strategy, side, requireConversation = false } = {}) {
  const C = require("./captain-model.js");
  const available = strategy ? { choice: !!strategy.capabilities?.choice, conversation: !!strategy.capabilities?.conversation } : null;
  const owned = world.ships.filter(s => side === undefined || s.side === side);
  const ships = owned.filter(s => s.alive && s.inventory.length);
  const ids = new Set(owned.map(s => s.id));
  const records = (world.captainLog || []).filter(e => ids.has(e.shipId));
  const invoked = { choice: records.filter(e => e.routing?.choiceInvoked).length,
    conversation: records.filter(e => e.routing?.conversationInvoked).length };
  const completedConversations = records.filter(e => e.routing?.conversationInvoked && !e.error && e.decision?.officer === "captain").length;
  const rows = ships.map(s => ({ shipId: s.id, side: s.side, ...C.routingStatus(s, available) }));
  const enabled = rows.filter(s => s.modelEnabled).length, reasons = [];
  if (!available) reasons.push("provider-availability-unknown");
  else if (!available.choice || !available.conversation) reasons.push("providers-unavailable");
  if (!enabled) reasons.push("no-installed-watch-programs");
  if (!invoked.conversation) reasons.push("captain-conversation-not-invoked");
  else if (!completedConversations) reasons.push("captain-conversation-not-completed");
  return { available, installedWatches: rows.filter(s => s.mode === "watch-enabled").length,
    defaultCaptains: rows.filter(s => s.mode === "captain-default").length, ships: rows, invoked,
    completedConversations, modelCaptainExercised: completedConversations > 0,
    ok: !requireConversation || reasons.length === 0, reasons,
    basis: "Accepted world programs and recorded invocation attempts/completions only. Drafted or sealed-but-rolled-back commands do not count. Availability is not enablement; invocation is not a successful response or tactical actuation." };
}
module.exports = { experimentTiming, experimentMatchOptions, runIndependentMatches, retainedGames, officerPreflight };
