"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { minimumCommanderWindow } = require("./ordinary-parameters.js");

const usage = `Relic Run private-player CLI
  node system-ai.cjs help [--url http://127.0.0.1:8787]
  node system-ai.cjs create --out <new-private-directory> [--input options.json] [--url ...]
  node system-ai.cjs observe --player credential.json [--brief] [--wait]
  node system-ai.cjs deploy|orders|concede|validate|preview|staff --player credential.json --input file.json
  node system-ai.cjs debrief --player credential.json --action prepare|submit|status [--input file.json] [--out file.json]
Debrief is offline: prepare consumes {terminalReason,lastObservation?,defectReport?}, submit consumes
the SAME player's reflection matching the saved request, status reports pending/complete.
Reasons: complete|time_limit|experiment_budget|decision_limit|error|opponent_stopped|defect_reported.
experiment_budget is a wall-clock experiment/operator cutoff, not the game's simulated time limit.
defectReport is the reporting player's bounded {summary,observed,expected,evidenceRefs?}.
Default artifact: <credential filename>.debrief.json (private, no token).
Use system-player-run.cjs runPlayer for automatic finally-closeout and the shared
playerBrief for every AI player. A host must resume that same player context to reflect.
Deploy accepts either a raw complete plan or {"plan":<complete plan>}; the HTTP
API requires the explicit plan wrapper. Missing plans never deploy a default.
Concede accepts {"phase":"deployment"|"planning","turn":<observed turn>}, using
your own credential. It irreversibly awards the opponent a win without changing
scores/cargo/time. Optional player judgment only; a failed forecast is not proof
that all winning/interdiction routes are impossible. Wait out resolving execution.
Reconcile uncertain delivery through POST .../receipt {action:"concede",turn};
retry only the identical payload. Normal same-context closeout still applies.
Use --input - for JSON on stdin. --wait polls for up to 60 seconds until your sealed
decision resolves; check submitted before issuing another decision. --brief removes
inventory/system detail, not contacts or public ephemerides; use full observe for tasking.
New-match options accept decisionCadence:"standard" (default), "extended-tactical",
or "fixed-planning".
New matches default to budget:125 and objectiveVisibility:"public-v1".
Initial deployment uses deploymentBudgetPolicy:"exact-v1" for every budget.
Choose objectiveVisibility:"hidden-v1" explicitly for undisclosed starting sites.
controllers defaults to {"a":"external","b":"heuristic"}: A is player-controlled,
B is the built-in autopilot. For two humans or persistent AI commanders, explicitly
create with controllers:{"a":"external","b":"external"} before initializing them.
At creation, list machine-controlled sides in automatedSides:["a","b"] (or just
the machine's side for a human-vs-AI match) to disable browser radio for those sides.
Optional planningClock:{initialSeconds,incrementSeconds} (Fischer wall-clock thinking bank per side;
default null = untimed; experimentMatchOptions defaults to 1200+90) runs only while that side's planning decision is
unsealed. Deployment is untimed. At 0 the server seals continue-standing-orders for every hull, discards
unsealed drafts and waits for the next increment; not a loss. Fixed planning grants increments at the
first decision and 600 s sync boundaries, not mid-window wakes. Observations show your own bank's
net change since the start and how much time you used on your last closed decision.
Optional timeLimit is null (default), 21600, 43200, 86400 or 172800 simulated
seconds. Read public timeRemaining; execution stops exactly at the limit.
More extractions wins, then destroyed enemy hardware purchase points (warheads 0),
otherwise draw. Authoritative materiel totals appear only in the final outcome.
Two extracted relics win immediately. At the clock limit rank extraction score,
then opposing destroyed non-warhead module purchase points, then draw. Opposing material
totals appear only at terminal: materialScore credits hardware destroyed BY each
side, not losses suffered. Result summaries say you lost N points / opponent lost
M points, with own causes and labelled post-match opposing loss causes.
Every warhead module scores zero, even intercepted; its purchase cost is unchanged.
Destroyed non-warhead missile support counts. Ordinary energy is not a casualty.
Interruptions consume simulated time, not a50-decision counter. A120s whole-
resolution wall guard is operator/host policy, never a physics rule.
Read public objectives/rules and choose a strategy before hardware; confirm the
current fleet fit. New matches require the full allowance before deployment:
default125 points, configurable25–300 in steps of5. rules.deploymentBudgetPolicy:"exact-v1"
marks this creation-scoped requirement; older marker-absent worlds retain their rules.
Public Trident Assault and Armed Pathfinders each spend125; other budgets use a full-budget editable proposal. None is automatic or a loadout/tactics constraint.
Inspect assembly for actual spent/remaining points; edit chosen modules or optionally
load an example, then validate and deploy. No purchases/refit are required during play.
Body radii, per-module physics/thrust, arrival240/max600km/s, three families/two scores,
site contention and private evidence rules are unchanged. The20/30/50
turn goals are unvalidated pacing targets, not a promise or AI-play result.
Unknown/incompatible profiles reject; existing matches never switch profiles.
signalPropagation:"instant-v1" opts into experimental instantaneous information
(sensing, beacons, communications). Lasers remain finite-light. Omit the option or
use "finite-v1" for ordinary rules. Existing matches cannot switch modes.
The extended-tactical creation option selects default/max180-second planning
windows throughout the match. Ordinary standard defaults to900/max3600;
skirmish starts at the shared minimum unless configured otherwise. Read public
decisionCadence and commandLimits; either player may request fewer integer seconds,
subject to the ${minimumCommanderWindow}-second floor. Plan fleet intent; captains react within the turn
under standing authority. Newly delivered decision-relevant evidence can interrupt
after the floor. No automatic resealing. Replay, restart and
continuation preserve the creation option; it cannot alter an existing match.
Fixed-planning uses commandLimits.defaultDuration execution windows (600s).
New delivered reachable contacts, site qualifications, operation evidence, cargo
changes and own failures can end a window early: incidents before ${minimumCommanderWindow}s wait until
the floor; later eligible incidents coalesce for10s. Reasons remain private.
Only own delivered flybyWindows authorize ${minimumCommanderWindow}s brief-combat exceptions. Both sides
can consent to continueWindows:1..6; the shorter allowance applies and significant
changes or completed plans stop continuation at a window boundary. Read turnReport
and rollout for the entire execution, not just recent events. All own hulls remain
editable. Author captain responses, doctrines or watches for own damage reactions.
Preview is not full-route sealing validation.
Fixed-planning submissions return once both inputs are durably sealed, with
resolving:true while execution runs. Observe --wait returns the last committed
boundary until execution completes; do not resubmit or treat that old boundary as
new evidence. The new boundary may show saved:false briefly while it is written. Polling does not consume planning turns.
Humans and AI players submit commands directly; staff assistance is optional.
Every ship has a standing-order captain. Set groups[].captain with intent,
reviewSeconds, responses, authority and fallback:'continue'; intent alone cannot
grant actions. The deterministic captain chooses the first eligible prepared
response. Read contracts.captains in protocol discovery for events and authority.
Protocol13 adds captain.watch for provider-independent verb/target choices and
explicit escalation to a tool-using captain. Read contracts.officers,
captainAuthority, receivedFleetIntelligence and captainProviders. Captains see
all fleet intelligence delivered to their ship, never undelivered pooled data.
Original commander orders remain in captain.fleetDirective; captain.amendments
attribute subsequent changes. Expanded authority must be delegated explicitly.
Read turnReport for captain-decision receipts across the whole execution:
lastDecision is only the latest review and can be continue after an earlier action.
Repeated selections may reaffirm unchanged settings, not new tactical maneuvers.
staff returns a draft only; it is never required for deployment or orders.
All commands accept --deadline <ISO timestamp with timezone> and --timing.
Reuse the SAME absolute deadline across invocations; expired deadlines send no requests.
Requests and polling sleeps are bounded by the remaining budget. Expiry exits nonzero
with DEADLINE_EXCEEDED; it never cancels sealed orders or advances the game. An aborted
POST may already have been accepted: observe before resubmitting, with a new explicit
budget. The CLI cannot bound agent thinking time between invocations.
--timing emits nonsecret JSON lines on stderr; stdout retains the normal API JSON.
http elapsedMs includes transport/server/body reading, NOT measured server CPU.
client_poll_wait measures local sleep while submitted remains true, NOT a proven
opponent wait or queue execution. No hidden queue/opponent state is inferred.
Errors retain the API's JSON issues, measured limits and recovery instructions.
Deployment errors also use code:INVALID_COMMAND with issues[].path under plan,
shipId when known, and DEPLOYMENT_SCHEMA / SYSTEMS_SCHEMA / SYSTEMS_SETTINGS codes.
Supply complete systems for every hull, including uninstalled hardware. Sensor and
deceiver groups must be arrays of mission objects with installed moduleIds.
Order validation collects independent group/ship/leg issues before applying anything.
Relic intelligence: relic.anchored contains survey bearings, candidates, fix and
identification; relic.mobile contains separate cargo bearings, fix and identification.
Protocol 6 / observation 2 defaults to THREE relics on distinct bodies, TWO to win.
Default plan.layer=2, each arrival group defaults to240 LOCAL km/s, editable0..600.
Use plan.arrivalGroups:[{id,entryBearing,heading,speed}] and ships[].arrivalGroup
for independent entries within your public ±π/4 arc and inward/tangential velocity.
Legacy bearing/heading/speed is one implicit group. Arrival radius is public arrival.radius (normally450000 LOCAL km);
arcs are equal and opposite; enemy choices stay private. Junctions have no docking-speed
limit: armed swept crossings preserve local velocity; deep-boundary excursions
are warnings, not defeat. Choose risk/margin yourself; never deploy directly in0.
For example two legal ascent legs (choose endpoints from your actual local state):
{"mode":"sequence","legs":[{"mode":"translate","nodeId":"gate-1-2-2-0","toLayer":1,"timeout":24000},{"mode":"translate","nodeId":"gate-0-1-2-0","toLayer":0,"timeout":24000}]}
Formation approach: {"groups":[{"shipIds":["a-1","a-2"],"flight":{"mode":"formation",
"id":"approach","objective":{"point":{"x":12000,"y":0,"vx":0,"vy":0,"layer":2}},
"pattern":"wedge","spacing":500,"approachBearing":0,"timeout":3600}}]}.
Identical IDs/specifications coordinate the addressed hulls with individual propulsion.
Omit arrivalAfter for a slowest-hull clock; echelonSeconds staggers arrivals.
Use objective.bodyId or delivered objective.contactId instead of point; offsets use
forward/lateral km along approachBearing. maintainStation follows fresh delivered
lead navigation after arrival. Preview.formations reports arrival/slot spread;
paths report per-hull timing, delta-v/heat and CV-contact closest/range entry.
Fuel is not modeled; range entry does not guarantee fire. Formation is a standalone
standing goal with a timeout, not a sequence leg or a weapon-system order.
Fast intercept: {"mode":"intercept","contactId":"<your local ranged contact>",
"profile":"least-time","range":2000,"horizon":21600}. Earliest found, not global
optimum; no hidden zero-relative-velocity constraint. Flyby uses profile:
"combat-flyby", opportunities:3 and enabled live lasers. Can target cargoId
instead of contactId, never both. Preview.paths[].intercept reports physical
window, closest approach, arrival relative velocity, scheduled energy
opportunities, target epoch/uncertainty. Opportunities are NOT guaranteed shots
or hits; pointing, duty, uncertainty and shields still apply. Standard retains12%
floor and8s freshness.
Interception remains weapon-range entry even with a warhead aboard.
Explicit terminal homing: {"mode":"strike","contactId":"<delivered ranged contact>",
"horizon":180}. Requires live warhead and propulsion; follows latest receiver-local
delivered estimates toward fuse range, not a confirmed hit. Missing or >180s-old
tracks terminate with lost-track. A freshly separated powered payload uses the same
command. No ordinary ship collision damage is modeled; unarmed strike is rejected.
Explicit target commitment:
{"systems":{"laser":{"mode":"track","targetId":"<your delivered enemy ranged contact>","firePolicy":"eliminate","enabled":true}}}
or groups[].moduleMissions[exact own laser ID] with the same fields. Eliminate
fires only positive estimated harm, including stale physically projectable
evidence, using continuing low-discrepancy covariance angles/interior radii and
periodic centers; up to5 fixed candidates include a center fallback. Unsafe
samples do not stall an otherwise legal opportunity. Only launched shots commit
the selected physical-module cursor; all blocked holds without spending.
Never switches to easier
contacts or targets authenticated own cargo. Rechargeable banks are depleted;
may expose ship, stale region speculative. Gaussian confidence is uncalibrated
and errors correlated: no guaranteed kill or cumulative independent-shot chance.
intercept.engagement separates current/conditional-at-entry module eligibility,
withheldReasons and unchecked safety from geometric window/scheduled energy.
No-found diagnostics include computed relative state, acceleration and budget;
not an optimal best-miss result. Friendly safety, pointing, shields and reach
still apply. No-found within horizon is not universal physical impossibility.
RelativeSpeed/approachBearing remain available with the legacy/rendezvous
profile; fast/flyby rejects those conflicting constraints. Sequence legs work
with the same profiles plus timeout.
Search has a250000-step budget; windowComplete:false marks truncated windows.
Standing plans flag forecastStale/hardwareLimited rather than silently replanning;
preview and replace flight explicitly. Empty/system-only orders preserve clocks.
Friendly rendezvous: {"groups":[{"shipIds":["a-1"],"flight":{"mode":"rendezvous","shipId":"a-2"}}]}.
Same-layer own ships match velocity under real thrust; ≤1 km / ≤0.1 km/s for10s
joins a local fleet ONLY without following flight legs. Hulls stay separate.
Dock can move exact installed IDs or merge all hardware (omit moduleIds):
{"reconfigure":[{"kind":"dock","shipId":"a-1","targetId":"a-2","moduleIds":["a-1:laser-1"]}]}.
If own[].localFleet.members[].ready is true, this executes at the sealed boundary;
otherwise it rendezvouses and completes after coupling. The local fleet has no captain.
objectives:{total,target,score:{a,b}} is extraction score; pickup earns no point.
Use publicRelicSites[].bodyId or relic.anchored.fixes[].bodyId for {mode:"capture",bodyId:"planet-2"}.
Use relic.mobile.tracks[].id for {mode:"capture",cargoId:"cargo-a-1"}.
For example: printf '%s' '{"turn":0,"command":{"duration":600,"groups":[{"shipIds":["a-1"],"flight":{"mode":"capture","bodyId":"planet-2"}}]}}' |
  node system-ai.cjs validate --player a.json --input -
Use a public starting site or actually surveyed body and your current turn; validation does not submit.
No implicit global target in multi-objective matches: fix/location/carriedByOwn
are null. ownCargo lists exact OWN cargo positions; tracks expose delivered
uncertainty and private evidence IDs, never hidden carrier IDs. Independent body
commitments survive unrelated cargo pickup/evidence. securedSites is own pickup
history, not remote truth. The following legacy alias rules apply ONLY to an
explicit relicCount:1,victoryTarget:1 match:
Both channels report lastReceivedAt, age and stale (>180 s). Legacy candidates aliases
anchored.candidates; fix/identification select mobile once observed, unless trajectory
and sustained survey support relic.settlement (an inference, not authenticated cargo).
Anchored evidence never clears the historical mobile fix. signalState is accepted
intelligence, not the latest ray: stale mobile remains mobile. fix keeps its epoch;
age/stale and projectedPositionSigma describe constant-velocity uncertainty growth,
not a bound on unknown manoeuvres. bearings is the mixed recent delivery history.
location always prefers exact own-carrier navigation; otherwise it is a sensor estimate.
own[].extraction.status distinguishes working, coupling, contested, no-relic-found and
cargo-acquired; complete means the machine cycle, NOT cargo. Read reason/action.
secured/cargo-extracted persists after scoring while the hull continues flight;
a new capture mission can start a new operation.
Contested means local opposing coupling interference, not a remote opponent report.
Explicit body capture retains independently surveyed captureTarget evidence even if
the preferred fix changes. Inconsistency, mobile evidence or a completed empty search
invalidates that commitment; replan explicitly. relic.localSites is your local search
history; anchored.bodyEvidence retains independent delivered body qualifications.
Systems patches preserve unchanged aging contact references; changed targets must
belong to the receiving ship's delivered contacts or an allowed own ally.
Read systemEnums and contracts.shieldTiming in protocol discovery before tasking
shield timing. steady, cycle, sync-open and sync-closed are legal; interleave is not.
Laser-linked sync-open lowers only for actual emitted pulses; withheld fire keeps
it raised. Sensor/deceiver sync-open follows that system's scheduled activity.
Body pointing: sensor, deceiver and shield accept {mode:"track",targetId:"planet-1"}
in layer0, including sensor/deceiver task groups. Public ephemerides keep the
aperture on the body; targetId is pointing. Keep chosen width/duty/effect.
No body detection through fold layers.
Survey evidence already accumulates during flybys; an exact orbit is not required.
own[].operationReadiness gives body altitude, relative speed and capture limits,
not a promised ETA. Normal approach is not a hardware failure.
Route comparison uses preview {turn,horizon,alternatives:[{name,command},...]}:
1-4 unique names, common horizon .05..21600, omit the top-level command. Each
alternative returns forecast or explicit error from the SAME own snapshot.
paths[].propulsion reports integrated propulsive deltaV, lastBurnEnd and finalCoast
within this horizon (not a promise of stealth or coasting until a later intercept).
paths[].milestones reports first qualified capture geometry and pickup in one
world (assumes:"relic-present"); null means not reached in this forecast, not
impossible. The assumption does not confirm the relic's presence.
This compares supplied general courses; it does NOT optimize synchronized arrivals
or discover a globally longest-coasting multi-ship approach.
contacts[].weaponEvidence explains eliminate designation eligibility and exactly
which delivered ranging/freshness criteria are missing. Navigation/operation
positions are not weapon-grade evidence; active tactical acquisition may produce
a different receiver-local ID. Eligible designation does not guarantee a shot.
commandLimits gives legal min/max/default turn duration and max preview horizon.
Close-body orbit/rendezvous/capture retargets within2000km of another surface get
a300s safety forecast at validation/sealing; predicted collisions are rejected.
Preview an explicit escape/outward burn first. Other routes and later portions
remain your responsibility; the check is not a whole-route safety guarantee.
Operator create supports {resumeFrom,resumeStateHash} to fork an immutable,
new-build continuation. It preserves actual physical state AND sealed inputs,
uses new credentials/debrief artifacts, and never modifies the original archive.
Advanced tactical journals require an offline source-verified resumeMigration proof;
see spec.html repaired-build continuation. Never substitute a new buildId in an old log.
Player commands never need operator authorization, opposing credentials or match logs.`;

function brief(o) {
  if (!o.own) return o;
  return Object.fromEntries(Object.entries(o).filter(([key]) =>
    !["physics", "costs", "rules", "limitations", "plan", "own", "events", "mode"].includes(key)).concat([
    ...(o.phase === "deployment" ? [["plan", o.plan], ["costs", o.costs], ["rules", o.rules]] : []),
    ["own", o.own.map(s => Object.fromEntries(["id", "name", "alive", "editable", "x", "y", "vx", "vy",
      "layer", "modules", "mass", "acceleration", "flight", "flightProgress", "interceptPlan", "captureTarget", "carryingRelic", "captureProgress", "extraction", "shieldBank",
      "docking", "localFleetId", "localFleet", "friendlyArrival", "operationReadiness", "effectiveSensors", "captain"]
      .filter(k => Object.hasOwn(s, k)).map(k => [k, s[k]])))],
    ["events", o.events.slice(-8)],
  ]));
}
function parseDeadline(value) {
  if (value === undefined) return null;
  const pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  const timestamp = Date.parse(value), date = value.slice(0, 10);
  if (!pattern.test(value) || !Number.isFinite(timestamp) ||
      new Date(Date.parse(date + "T00:00:00Z")).toISOString().slice(0, 10) !== date)
    throw new Error("--deadline requires a valid absolute ISO timestamp with timezone, e.g. 2026-10-11T03:00:00Z.");
  return timestamp;
}
function deadlineError() {
  const error = new Error("Deadline expired; no further requests will be sent. Sealed orders are not cancelled. An in-flight POST may have succeeded; observe before resubmitting with a new explicit budget.");
  error.code = "DEADLINE_EXCEEDED";
  return error;
}
async function cli(argv, runtime = {}) {
  const now = runtime.now || Date.now, requestFetch = runtime.fetch || fetch;
  const sleep = runtime.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const emit = runtime.timing || (record => console.error(JSON.stringify(record)));
  const command = argv.shift() || "help", flags = {};
  while (argv.length) {
    const flag = argv.shift();
    if (["--brief", "--wait", "--timing"].includes(flag)) flags[flag.slice(2)] = true;
    else if (["--url", "--out", "--input", "--player", "--deadline", "--action"].includes(flag) && argv.length) flags[flag.slice(2)] = argv.shift();
    else throw new Error(`Unknown or incomplete flag ${flag}.\n${usage}`);
  }
  if (command === "debrief") throw new Error("Use system-ai.cjs for debrief.");
  if (!["help", "create", "observe", "deploy", "orders", "concede", "validate", "preview", "staff"].includes(command)) throw new Error(usage);
  if (flags.action) throw new Error("--action is only valid for debrief.");
  const deadline = parseDeadline(flags.deadline);
  const remaining = () => deadline === null ? null : Math.max(0, deadline - now());
  const checkDeadline = () => { if (deadline !== null && now() >= deadline) throw deadlineError(); };
  checkDeadline();
  let pollCount = 0;
  const timing = record => { if (flags.timing) emit({ ...record, pollCount, deadlineRemainingMs: remaining() }); };
  async function requestOnce(route, endpoint, options, timeoutMs) {
    checkDeadline();
    const budget = Math.min(timeoutMs, remaining() ?? Infinity);
    if (!(budget > 0)) throw deadlineError();
    const controller = new AbortController(), started = now();
    const timer = setTimeout(() => controller.abort(), Math.min(budget, 2147483647));
    let status = null, responseBytes = 0, outcome = "error";
    try {
      checkDeadline();
      const response = await requestFetch(url + route, { ...options, signal: controller.signal });
      status = response.status;
      let text = "";
      const decoder = new TextDecoder();
      if (response.body) for await (const chunk of response.body) {
        responseBytes += chunk.byteLength;
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
      checkDeadline();
      outcome = response.ok ? "ok" : "http_error";
      return { response, text };
    } catch (error) {
      if (deadline !== null && now() >= deadline) { outcome = "deadline"; throw deadlineError(); }
      if (controller.signal.aborted) {
        outcome = "timeout";
        const timeout = new Error("HTTP request timed out; observe before retrying an in-flight submission.");
        timeout.code = "REQUEST_TIMEOUT";
        throw timeout;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      timing({ category: "http", endpoint, method: options.method || "GET", status,
        responseBytes, elapsedMs: Math.max(0, now() - started), outcome });
    }
  }
  async function request(route, endpoint, options, timeoutMs = 60000) {
    const started = now(), retryable = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE",
      "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
    for (let attempt = 0; ; attempt++) {
      try { return await requestOnce(route, endpoint, options, timeoutMs - (now() - started)); }
      catch (error) {
        const code = error.code || error.cause?.code, delay = (attempt + 1) * 200;
        if ((options.method || "GET") !== "GET" || attempt >= 2 || !retryable.has(code) ||
            now() - started + delay >= timeoutMs) throw error;
        checkDeadline();
        if (remaining() !== null && remaining() <= delay) throw error;
        emit({ category: "transport_retry", endpoint, method: "GET", code, attempt: attempt + 1, delayMs: delay });
        await sleep(delay);
        checkDeadline();
      }
    }
  }
  const player = flags.player ? JSON.parse(await fs.readFile(flags.player, "utf8")) : null;
  if (!["help", "create"].includes(command) && (!player?.token || !player?.matchId || !["a", "b"].includes(player.side)))
    throw new Error("Use --player with your own Relic Run credential.");
  const url = player?.url || flags.url || process.env.CBEAMS_URL || "http://127.0.0.1:8787";
  const origin = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) || origin.protocol !== "http:" || origin.username || origin.password)
    throw new Error("This local game CLI accepts only localhost HTTP URLs.");
  let input = {};
  if (flags.input === "-") { let text = ""; for await (const chunk of process.stdin) text += chunk; input = JSON.parse(text); }
  else if (flags.input) input = JSON.parse(await fs.readFile(flags.input, "utf8"));
  if (command === "deploy" && input && typeof input === "object" && !Array.isArray(input) && !Object.hasOwn(input, "plan"))
    input = { plan: input };
  if (command === "create" && !flags.out) throw new Error("create requires --out <new-private-directory>.");
  const headers = { "Content-Type": "application/json" };
  let route = "/api/system", method = "GET";
  if (command === "create") {
    checkDeadline();
    await fs.mkdir(flags.out, { mode: 0o700 });
    const { response: page, text } = await request("/system.html", "/system.html", {});
    if (!page.ok) throw new Error(`Cannot load local operator page: HTTP ${page.status}.`);
    const match = text.match(/window.CBEAMS_BUILD=(\{.*?\});/);
    if (!match) throw new Error("Could not obtain local operator authorization.");
    headers["X-Cbeams-Token"] = JSON.parse(match[1]).token;
    route += "/matches"; method = "POST";
  } else if (command !== "help") {
    headers.Authorization = `Bearer ${player.token}`;
    route += `/matches/${encodeURIComponent(player.matchId)}` + (command === "observe" ? "" : "/" + command);
    if (command !== "observe") method = "POST";
  }
  const waitDeadline = now() + 60000;
  const endpoint = command === "create" ? "/api/system/matches" : command === "help" ? route :
    "/api/system/matches/:matchId" + (command === "observe" ? "" : "/" + command);
  let result;
  do {
    const { response, text } = await request(route, endpoint, { method, headers,
      ...(method === "POST" ? { body: JSON.stringify(input) } : {}) });
    result = JSON.parse(text);
    if (runtime.onResult) await runtime.onResult(result, { command, ok: response.ok, status: response.status });
    if (!response.ok) { (runtime.output || console.log)(JSON.stringify(result, null, 2)); process.exitCode = 1; return; }
    if (command !== "observe" || !flags.wait || !result.submitted || result.phase === "complete" || now() >= waitDeadline) break;
    checkDeadline();
    const duration = Math.min(1000, waitDeadline - now(), remaining() ?? Infinity), started = now();
    await sleep(duration);
    timing({ category: "client_poll_wait", endpoint, method, status: null, responseBytes: 0,
      elapsedMs: Math.max(0, now() - started), outcome: "submitted" });
    checkDeadline();
    if (now() >= waitDeadline) break;
    pollCount++;
  } while (true);
  if (command === "create") {
    const players = {};
    for (const side of ["a", "b"]) {
      players[side] = path.resolve(flags.out, side + ".json");
      await fs.writeFile(players[side], JSON.stringify({ url, matchId: result.matchId, ...result.players[side] }) + "\n", { flag: "wx", mode: 0o600 });
    }
    result.players = players;
  }
  if (command === "help") result.cli = usage;
  (runtime.output || console.log)(JSON.stringify(flags.brief ? brief(result) : result, null, 2));
  return result;
}
module.exports = { brief, cli, parseDeadline, usage };
