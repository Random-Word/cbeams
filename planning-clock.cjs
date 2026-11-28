"use strict";
// Per-side Fischer planning clock. Wall-clock thinking time is a game rule
// separate from simulated time: a side's bank drains only while that side has
// an unsealed decision at a live planning boundary. Pure state helpers; the
// match service owns timers, persistence and eligibility.
const PRESETS = Object.freeze({
  untimed: null,
  standard: Object.freeze({ initialSeconds: 2700, incrementSeconds: 90 }),
  rapid: Object.freeze({ initialSeconds: 1200, incrementSeconds: 45 }),
});
const LIMITS = Object.freeze({ initialSeconds: [60, 86400], incrementSeconds: [0, 3600] });
const SIDES = ["a", "b"];

function fail(message) { return Object.assign(new Error(message), { status: 400, code: "PLANNING_CLOCK_CONFIG" }); }
function normalize(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["initialSeconds", "incrementSeconds"].includes(key)))
    throw fail("planningClock must be null (untimed) or {initialSeconds, incrementSeconds}.");
  for (const [key, [min, max]] of Object.entries(LIMITS))
    if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max)
      throw fail(`planningClock.${key} must be an integer from ${min} to ${max} seconds.`);
  return { initialSeconds: value.initialSeconds, incrementSeconds: value.incrementSeconds };
}
function create(config) {
  const normalized = normalize(config);
  if (!normalized) return null;
  return { version: 1, ...normalized, deployment: "untimed",
    sides: Object.fromEntries(SIDES.map(side => [side, { bankMs: normalized.initialSeconds * 1000, turn: null, flagFalls: 0 }])),
    history: [] };
}
// Low-bank warning threshold: two increments, bounded to 1-10 minutes.
const lowBankSeconds = clock => Math.min(600, Math.max(60, 2 * clock.incrementSeconds));
const open = (clock, side, turn) => clock.history.findLast(h => h.side === side && h.turn === turn);
// The increment is added at every new planning boundary, including the first.
function begin(clock, side, turn) {
  const own = clock.sides[side];
  if (own.turn === turn) return false;
  own.bankMs = Math.max(0, own.bankMs) + clock.incrementSeconds * 1000;
  own.turn = turn;
  clock.history.push({ side, turn, startBankMs: own.bankMs, incrementMs: clock.incrementSeconds * 1000, spentMs: 0, outcome: "open" });
  return true;
}
function charge(clock, side, ms) {
  if (!(ms > 0)) return;
  const own = clock.sides[side], entry = open(clock, side, own.turn);
  own.bankMs -= ms;
  if (entry) entry.spentMs += ms;
}
function close(clock, side, outcome, extra = {}, replace = false) {
  const own = clock.sides[side], entry = open(clock, side, own.turn);
  if (!entry || entry.outcome !== "open" && !replace) return null;
  Object.assign(entry, { outcome, endBankMs: Math.max(0, own.bankMs), ...extra });
  return entry;
}
const remainingMs = (clock, side, runningSince, now) =>
  clock.sides[side].bankMs - (runningSince == null ? 0 : Math.max(0, now - runningSince));
const latestFlagFall = (clock, side) => clock.history.findLast(h => h.side === side && h.outcome === "flag-fall") || null;
const seconds = ms => Math.round(ms / 100) / 10;
function flagFallReport(entry) {
  return entry ? { turn: entry.turn, sealed: "continue-standing-orders", continued: entry.continued ?? null,
    draftsDiscarded: true, ...(entry.sealError ? { sealError: entry.sealError } : {}),
    message: `Planning clock reached 0 at turn ${entry.turn}: the server sealed continue-standing-orders for every hull; unsealed drafts were discarded. Not a loss.` } : null;
}
// Own-only private view. Never include the other side's bank or seal timing.
function view(clock, side, { runningSince = null, now = Date.now(), state, phase, turn }) {
  const own = clock.sides[side], remaining = Math.max(0, remainingMs(clock, side, runningSince, now));
  const entry = phase === "planning" && own.turn === turn ? open(clock, side, turn) : null;
  const elapsed = entry ? entry.spentMs + (runningSince == null ? 0 : Math.max(0, now - runningSince)) : 0;
  const low = lowBankSeconds(clock), flagFall = latestFlagFall(clock, side);
  return { initialSeconds: clock.initialSeconds, incrementSeconds: clock.incrementSeconds,
    remainingSeconds: seconds(remaining), turnElapsedSeconds: seconds(elapsed), state,
    lowBankSeconds: low, lowBank: state === "running" && remaining <= low * 1000,
    flagged: !!entry && entry.outcome === "flag-fall", flagFalls: own.flagFalls, deployment: "untimed",
    ...(flagFall ? { flagFall: flagFallReport(flagFall) } : {}) };
}
// Post-match/replay disclosure of both sides' complete clock histories.
function publicHistory(clock) {
  if (!clock) return null;
  return { initialSeconds: clock.initialSeconds, incrementSeconds: clock.incrementSeconds, deployment: "untimed",
    sides: Object.fromEntries(SIDES.map(side => [side, { flagFalls: clock.sides[side].flagFalls,
      remainingSeconds: seconds(Math.max(0, clock.sides[side].bankMs)),
      boundaries: clock.history.filter(h => h.side === side).map(h => ({ turn: h.turn, startSeconds: seconds(h.startBankMs),
        spentSeconds: seconds(h.spentMs), outcome: h.outcome,
        ...(h.endBankMs !== undefined ? { endSeconds: seconds(h.endBankMs) } : {}) })) }])) };
}
function format(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}
module.exports = { PRESETS, LIMITS, normalize, create, begin, charge, close, remainingMs, view, publicHistory,
  lowBankSeconds, flagFallReport, format };
