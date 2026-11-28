"use strict";
const { setDevFlags } = require("./dev-flags.cjs");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, readJSON, privateDirectory, lock } = require("./durable-store.cjs");
const Debrief = require("./system-player-run.cjs");
const Runner = require("./skirmish-run.cjs");
const CaptainGate = require("./skirmish-captain-gate.cjs");
const sides = ["a", "b"], sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fail = message => Object.assign(new Error(message), { code: "CAMPAIGN_CONFIGURATION" });
async function directory(dir, create = false) {
  if (typeof dir !== "string") throw fail("Choose a campaign directory under this worktree's .test-work/.");
  dir = path.resolve(dir);
  const root = path.join(__dirname, ".test-work"), relative = path.relative(root, dir);
  if (!relative || relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative))
    throw fail("Choose a campaign directory under this worktree's .test-work/.");
  // Check ancestors as well: a private leaf must not redirect storage outside this worktree.
  let current = __dirname;
  for (const part of [".test-work", ...relative.split(path.sep)]) {
    current = path.join(current, part);
    if (create) await fs.mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const info = await fs.lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw fail("Campaign storage cannot contain symlink directories.");
  }
  await privateDirectory(dir);
  return dir;
}
async function initialize({ dir, players, provider = "sdk" }) {
  setDevFlags({ experiment: true });
  if (!["sdk", "acp"].includes(provider) || !players || typeof players !== "object" || Array.isArray(players) ||
      Object.keys(players).length < 2 || Object.keys(players).length > 32 || Object.entries(players).some(([id, model]) =>
        !/^[a-z][a-z0-9_-]{0,47}$/.test(id) || typeof model !== "string" || !model.trim() || model.length > 200 || /[\r\n]/.test(model)))
    throw fail("Supply 2–32 unique named players (name=model), bounded model names, and provider sdk|acp.");
  dir = await directory(dir, true);
  const release = await lock(path.join(dir, "campaign-lock"));
  try {
    if (await readJSON(path.join(dir, "campaign.json"), true)) throw fail("Campaign exists; preserve its notebook history.");
    const campaign = { version: 1, provider, createdAt: new Date().toISOString(),
      players: Object.fromEntries(Object.entries(players).map(([id, model]) => [id, { model, currentNotebook: 0, notebooks: [] }])),
      games: [] };
    await atomicJSON(path.join(dir, "campaign.json"), campaign);
    return campaign;
  } finally { await release(); }
}
async function immutable(filename, bytes) {
  try { await fs.writeFile(filename, bytes, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const info = await fs.lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o600 ||
        !Buffer.from(await fs.readFile(filename)).equals(Buffer.from(bytes)))
      throw fail("Refusing to overwrite an existing notebook version.");
  }
}
async function currentNotebook(dir, player) {
  if (!player.currentNotebook) return "";
  const entry = player.notebooks.find(n => n.version === player.currentNotebook);
  if (!entry || !Number.isSafeInteger(entry.bodyOffset) || entry.bodyOffset < 0) throw fail("Invalid notebook history.");
  const filename = path.resolve(dir, entry.file);
  if (!filename.startsWith(path.join(dir, "notebooks") + path.sep)) throw fail("Invalid notebook path.");
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o600) throw fail("Notebook must be a private regular file.");
  const bytes = await fs.readFile(filename), notebook = bytes.subarray(entry.bodyOffset).toString("utf8");
  if (sha(bytes) !== entry.sha256 || sha(notebook) !== entry.notebookSha256 || !notebook.trim() || notebook.length > 8000)
    throw fail("Notebook integrity check failed; preserve the original version.");
  return notebook;
}
async function experimentalBriefings(options) {
  const texts = {}, sources = { a: [], b: [] }, contributions = { a: [], b: [] };
  for (const [option, sidesForOption] of [["briefing", sides], ["briefing-a", ["a"]], ["briefing-b", ["b"]]]) {
    const filename = options[option];
    if (filename === undefined) continue;
    let text;
    try { text = await fs.readFile(filename, "utf8"); }
    catch (error) {
      if (error.code === "ENOENT") throw fail(`Briefing file not found: ${filename}`);
      throw fail(`Could not read briefing file ${filename}: ${error.message}`);
    }
    if (!text.trim()) throw fail(`Briefing file is empty: ${filename}`);
    for (const side of sidesForOption) {
      const previous = texts[side] ?? "", separatorChars = previous && !previous.endsWith("\n") ? 1 : 0;
      texts[side] = previous ? previous + (separatorChars ? "\n" : "") + text : text;
      sources[side].push(path.basename(filename));
      contributions[side].push({ chars: text.length, separatorChars });
    }
  }
  return { briefings: texts, briefingSources: sources, briefingContributions: contributions };
}
function briefingProjection(assignments) {
  return Object.fromEntries(sides.flatMap(side => {
    const briefing = assignments[side]?.experimentalBriefing;
    return briefing ? [[side, { sha256: briefing.sha256, chars: briefing.chars, sources: briefing.sources }]] : [];
  }));
}
async function closeout(runDir, side, matchId) {
  const playerDir = path.join(runDir, "controllers", side);
  try {
    const proof = await Debrief.status({ playerFile: path.join(playerDir, "player.json"), out: path.join(playerDir, "debrief.json") });
    if (proof.matchId !== matchId || proof.side !== side) throw fail("Closeout belongs to another game.");
    return { proof, debriefStatus: proof.debriefStatus };
  } catch (error) {
    return { debriefStatus: error.code === "ENOENT" ? "not_started" : "unavailable",
      code: error.code === "ENOENT" ? "CLOSEOUT_MISSING" : "CLOSEOUT_VERIFICATION_FAILED" };
  }
}
async function finishGame(dir, campaign, game, result, reason) {
  const runDir = path.join(dir, game.runDir);
  game.matchId = result?.matchId ?? game.matchId ?? null;
  game.runPhase = result?.phase ?? null;
  if (result?.requireCaptainOrders) game.requireCaptainOrders = true;
  if (typeof result?.captainOrdersRequirementDisclosed === "boolean")
    game.captainOrdersRequirementDisclosed = result.captainOrdersRequirementDisclosed;
  game.phase = reason && !result?.endedAt ? "abandoned" : result?.phase ?? game.phase;
  if (result?.captainOrdersGate) game.captainOrdersGate = result.captainOrdersGate;
  if (result?.captainOrdersStop) {
    game.status = "unfinished"; game.terminalReason = result.captainOrdersStop.reason;
    game.captainOrdersStop = result.captainOrdersStop; game.phase = "captain-orders-gated";
  }
  if (reason) game.finalization = { at: Date.now(), reason };
  for (const side of sides) {
    const assigned = game.sides[side], player = campaign.players[assigned.identity];
    const { proof, ...summary } = await closeout(runDir, side, game.matchId);
    game.closeouts[side] = { ...summary, terminalReason: proof?.closeout.terminalReason ?? null,
      reflectionHash: proof?.reflectionHash ?? null };
    game.notebookVersions[side] = { identity: assigned.identity, previous: player.currentNotebook,
      current: player.currentNotebook, produced: null, retainedPrevious: true, reason: summary.debriefStatus };
    if (summary.debriefStatus !== "complete") continue;
    if (!Object.hasOwn(proof.request.schema, "notebook")) {
      game.notebookVersions[side].reason = "notebook-not-required"; continue;
    }
    const version = player.notebooks.length + 1, notebook = proof.reflection.notebook;
    const provenance = { game: game.number, matchId: game.matchId, scenario: game.scenario, side, role: assigned.role, model: player.model,
      identity: assigned.identity, terminalReason: proof.closeout.terminalReason, outcome: proof.closeout.lastKnown?.outcome ?? null,
      reflectionHash: proof.reflectionHash };
    const header = `# ${assigned.identity} notebook v${version}\n\nProvenance:\n\`\`\`json\n${JSON.stringify(provenance, null, 2)}\n\`\`\`\n\n## Notebook\n\n`;
    const filename = path.join("notebooks", assigned.identity, `v${version}.md`), bytes = header + notebook;
    await privateDirectory(path.join(dir, "notebooks")); await privateDirectory(path.dirname(path.join(dir, filename)));
    await immutable(path.join(dir, filename), bytes);
    player.notebooks.push({ version, file: filename, ...provenance, sha256: sha(bytes),
      notebookSha256: sha(notebook), bodyOffset: Buffer.byteLength(header) });
    player.currentNotebook = version;
    game.notebookVersions[side] = { identity: assigned.identity, previous: assigned.notebookVersionUsed, current: version,
      produced: version, retainedPrevious: false, reason: "verified-same-session-reflection" };
  }
  if (game.phase === "complete" && sides.some(side => game.closeouts[side].debriefStatus !== "complete"))
    game.phase = "closeout-pending";
  game.endedAt = result?.endedAt ?? Date.now();
  await atomicJSON(path.join(dir, "campaign.json"), campaign);
  return game;
}
async function unresolved(dir) {
  const campaign = await readJSON(path.join(dir, "campaign.json")), game = campaign.games.at(-1);
  if (!game || game.endedAt) throw fail("No unresolved latest game; recovery/finalization cannot reopen a finished campaign game.");
  return { campaign, game, runDir: path.join(dir, game.runDir) };
}
async function resume({ dir, requireCaptainOrders = false, signal }, runtime = {}) {
  setDevFlags({ experiment: true });
  if (typeof requireCaptainOrders !== "boolean") throw fail("requireCaptainOrders must be boolean.");
  dir = await directory(dir);
  const release = await lock(path.join(dir, "campaign-lock"));
  try {
    const { campaign, game, runDir } = await unresolved(dir);
    const gateRequested = requireCaptainOrders || game.requireCaptainOrders;
    let result;
    try { result = await (runtime.resume || Runner.resume)({ dir: runDir, signal,
      ...(gateRequested ? { requireCaptainOrders: true } : {}) }); }
    catch (error) {
      const saved = await readJSON(path.join(runDir, "run.json"), true);
      if (saved?.requireCaptainOrders) game.requireCaptainOrders = true;
      if (saved?.phase === "interrupted") {
        game.phase = "interrupted"; game.matchId = saved.matchId;
        await atomicJSON(path.join(dir, "campaign.json"), campaign);
      }
      throw error;
    }
    if (gateRequested) game.requireCaptainOrders = true;
    if (result.phase === "interrupted" || signal?.aborted) {
      game.phase = "interrupted"; game.matchId = result.matchId;
      await atomicJSON(path.join(dir, "campaign.json"), campaign);
      return game;
    }
    return await finishGame(dir, campaign, game, result);
  } finally { await release(); }
}
async function finalize({ dir, reason }, runtime = {}) {
  setDevFlags({ experiment: true });
  if (typeof reason !== "string" || !reason.trim() || reason.length > 4000)
    throw fail("Finalization requires a nonempty --reason (at most 4000 characters); it never creates reflections.");
  dir = await directory(dir);
  const release = await lock(path.join(dir, "campaign-lock"));
  let releaseRun;
  try {
    const { campaign, game, runDir } = await unresolved(dir);
    releaseRun = await (runtime.claimIdle || Runner.claimIdle)(runDir);
    const result = await readJSON(path.join(runDir, "run.json"), true);
    return await finishGame(dir, campaign, game, result, reason);
  } finally { try { await releaseRun?.(); } finally { await release(); } }
}
async function next({ dir, scenario, a, b, defenderSide = "a", seed = 1573, budget = 125,
  playMinutes = 40, debriefMinutes = 5, briefings = {}, briefingSources = {}, briefingContributions = {}, heapMB = 12288,
  requireCaptainOrders = false,
  officers = process.env.CBEAMS_OFFICERS, decisionAuthRoot = process.env.CBEAMS_DECISION_AUTH_ROOT, signal }, {
  run = Runner.run, onStart = event => console.log(JSON.stringify(event)),
} = {}) {
  setDevFlags({ experiment: true });
  if (!["skirmish", "relic-run"].includes(scenario) || !sides.includes(defenderSide) || a === b)
    throw fail("Choose skirmish|relic-run, defender a|b and two distinct player identities.");
  if (typeof requireCaptainOrders !== "boolean") throw fail("requireCaptainOrders must be boolean.");
  if (!briefings || typeof briefings !== "object" || Array.isArray(briefings) ||
      Object.entries(briefings).some(([side, text]) => !sides.includes(side) || typeof text !== "string"))
    throw fail("Experimental briefings must contain per-side text.");
  if (!briefingSources || typeof briefingSources !== "object" || Array.isArray(briefingSources) ||
      Object.entries(briefingSources).some(([side, names]) => !sides.includes(side) ||
        !Array.isArray(names) || names.some(name => typeof name !== "string")))
    throw fail("Experimental briefing sources must contain per-side file names.");
  if (!briefingContributions || typeof briefingContributions !== "object" || Array.isArray(briefingContributions) ||
      Object.entries(briefingContributions).some(([side, entries]) => !sides.includes(side) || !Array.isArray(entries) ||
        entries.some(entry => !entry || !Number.isSafeInteger(entry.chars) || entry.chars < 0 ||
          ![0, 1].includes(entry.separatorChars))))
    throw fail("Experimental briefing contributions must contain per-side character lengths.");
  for (const side of sides) {
    const text = briefings[side] ?? "";
    if (text && !text.trim())
      throw fail(`Experimental briefing for side ${side} cannot be blank.`);
  }
  const briefingPlan = Runner.composeBriefings({
    scenarioKind: scenario, defenderSide, seed, budget, briefings, briefingContributions, requireCaptainOrders,
  });
  for (const side of sides) {
    const text = briefingPlan.effectiveBriefings[side], parts = briefingPlan.parts[side];
    if (text.length > CaptainGate.BRIEFING_LIMIT)
      throw fail(`Effective briefing for side ${side} is ${text.length} characters (limit ${CaptainGate.BRIEFING_LIMIT}; ` +
        `scenario ${parts.scenario}, experimental ${parts.experimental}${parts.experimentalSources.length ?
          ` (files ${parts.experimentalSources.map((chars, index) => `${index + 1}=${chars}`).join(", ")})` : ""}, ` +
        `captain-orders ${parts.captainOrders}, ` +
        `separators ${parts.separators}).`);
  }
  require("./system-experiment-run.cjs").experimentTiming({ playMinutes, debriefMinutes });
  const officerConfiguration = require("./skirmish-officers.cjs").configuration({ officers, decisionAuthRoot });
  dir = await directory(dir);
  const release = await lock(path.join(dir, "campaign-lock"));
  let result;
  try {
    const campaign = await readJSON(path.join(dir, "campaign.json"));
    if (![a, b].every(id => Object.hasOwn(campaign.players, id))) throw fail("Both identities must be initialized in this campaign.");
    if (campaign.games.some(game => !game.endedAt)) throw fail("A prior game is unresolved; inspect its recorded status before starting another.");
    const number = campaign.games.length + 1, relative = path.join("games", `${String(number).padStart(2, "0")}-${scenario}`);
    const runDir = path.join(dir, relative), statusFile = path.join(runDir, "status.json");
    const assignments = Object.fromEntries(sides.map(side => {
      const identity = side === "a" ? a : b, player = campaign.players[identity];
      return [side, { identity, model: player.model, notebookVersionUsed: player.currentNotebook,
        role: scenario === "skirmish" ? side === defenderSide ? "defender" : "attacker" : "commander" }];
    }));
    for (const side of sides) {
      const text = briefings[side] ?? "";
      if (text) assignments[side].experimentalBriefing = {
        sha256: sha(text), chars: text.length,
        sources: (briefingSources[side] ?? []).map(name => path.basename(name)),
        text,
      };
    }
    const notebooks = Object.fromEntries(await Promise.all(sides.map(async side =>
      [side, await currentNotebook(dir, campaign.players[assignments[side].identity])])));
    await privateDirectory(path.join(dir, "games")); await privateDirectory(runDir);
    const game = { number, scenario, seed, budget, defenderSide: scenario === "skirmish" ? defenderSide : null,
      runDir: relative, statusFile, sides: assignments, phase: "starting", startedAt: Date.now(),
      playMinutes, debriefMinutes, officers: officerConfiguration, closeouts: {}, notebookVersions: {} };
    if (requireCaptainOrders) game.requireCaptainOrders = true;
    campaign.games.push(game);
    await atomicJSON(path.join(dir, "campaign.json"), campaign);
    try {
      await onStart({ type: "campaign-game-start", game: number, runDir, statusFile });
      game.phase = "running"; await atomicJSON(path.join(dir, "campaign.json"), campaign);
      result = await run({ dir: runDir, scenario, defenderSide, seed, budget, playMinutes, debriefMinutes,
        models: Object.fromEntries(sides.map(side => [side, assignments[side].model])),
        provider: campaign.provider, briefings, notebooks, campaign: true, heapMB, officers, decisionAuthRoot, signal,
        ...(requireCaptainOrders ? { requireCaptainOrders: true } : {}) });
      game.matchId = result.matchId; game.runPhase = result.phase; game.phase = result.phase;
    } catch (error) {
      game.phase = signal?.aborted ? "interrupted" : "failed";
      game.error = typeof error.code === "string" && /^[A-Z_]{1,64}$/.test(error.code) ? error.code : "CAMPAIGN_RUN_FAILED";
      // The runner may have accepted a match before failing. Keep that identity and all evidence.
      result = await readJSON(path.join(runDir, "run.json"), true);
      game.matchId = result?.matchId ?? null;
      if (!signal?.aborted) await atomicJSON(path.join(runDir, "failure.json"), { at: Date.now(), code: game.error,
        message: await Runner.sanitizedFailureMessage(error, runDir) });
    }
    if (signal?.aborted || result?.phase === "interrupted" || game.phase === "failed" && result && !result.endedAt) {
      if (signal?.aborted || result?.phase === "interrupted") game.phase = "interrupted";
      await atomicJSON(path.join(dir, "campaign.json"), campaign);
      return game;
    }
    return await finishGame(dir, campaign, game, result);
  } finally { await release(); }
}
async function status(dir) {
  dir = await directory(dir);
  const campaign = await readJSON(path.join(dir, "campaign.json")), game = campaign.games.at(-1);
  const live = game ? await readJSON(game.statusFile, true) : null;
  return { games: campaign.games.length, currentGame: game?.number ?? null, matchId: live?.matchId ?? game?.matchId ?? null,
    phase: game?.endedAt ? game.phase : live?.phase ?? game?.phase ?? "ready",
    campaignPhase: game?.phase ?? "ready", statusFile: game?.statusFile ?? null,
    accepted: live?.accepted ?? null, officers: game?.officers ?? null, closeouts: game?.closeouts ?? {},
    coached: sides.filter(side => game?.sides?.[side]?.experimentalBriefing),
    experimentalBriefings: briefingProjection(game?.sides ?? {}),
    ...(game?.requireCaptainOrders ? { requireCaptainOrders: true,
      captainOrdersRequirementDisclosed: live?.captainOrdersRequirementDisclosed ?? game.captainOrdersRequirementDisclosed ?? null,
      captainOrdersGate: live?.captainOrdersGate ?? game.captainOrdersGate ?? null,
      captainOrdersStop: live?.captainOrdersStop ?? game.captainOrdersStop ?? null,
      status: game.status ?? (live?.captainOrdersStop ? "unfinished" : null),
      terminalReason: game.terminalReason ?? live?.captainOrdersStop?.reason ?? null } : {}),
    notebookVersions: Object.fromEntries(Object.entries(campaign.players).map(([id, p]) => [id, p.currentNotebook])) };
}
async function digest(dir) {
  dir = await directory(dir);
  const release = await lock(path.join(dir, "campaign-lock"));
  try {
    const campaign = await readJSON(path.join(dir, "campaign.json")), lines = ["# Campaign digest", "",
      "Private, post-match player-authored learning; not a replay audit. Games with experimental briefings are coached and must not be reported as spontaneous play.", ""];
    for (const [id, player] of Object.entries(campaign.players)) {
      lines.push(`## ${id} (${player.model})`, "", "### Versions", "");
      for (const entry of player.notebooks)
        lines.push(`- v${entry.version}: game ${entry.game}, ${entry.matchId}, ${entry.scenario}, side ${entry.side}, ${entry.role}; reflection ${entry.reflectionHash}; ${entry.file}`);
      lines.push("", "### Latest complete notebook", "", await currentNotebook(dir, player) || "(none)", "");
    }
    for (const game of campaign.games) {
      lines.push(`## Game ${game.number}: ${game.scenario} (${game.matchId ?? "not created"})`, "", `Phase: ${game.phase}`, "");
      const coached = sides.filter(side => game.sides?.[side]?.experimentalBriefing);
      lines.push(`Coached sides: ${coached.length ? coached.join(", ") : "none"}${coached.length ? " (experimental briefing; not spontaneous play)" : ""}`, "");
      for (const side of coached) {
        const briefing = game.sides[side].experimentalBriefing;
        lines.push(`Experimental briefing, side ${side}: sha256 ${briefing.sha256}, ${briefing.chars} characters, sources ${briefing.sources.length ? briefing.sources.join(", ") : "(direct API text)"}`, "");
      }
      if (!game.endedAt) { lines.push("Unresolved run; reflections withheld from this digest.", ""); continue; }
      for (const side of sides) {
        const { proof, debriefStatus } = await closeout(path.join(dir, game.runDir), side, game.matchId);
        lines.push(`### ${game.sides[side].identity}, side ${side}, ${game.sides[side].role}`, "", `Debrief: ${debriefStatus}`, "");
        if (debriefStatus !== "complete") continue;
        lines.push(`Reflection: ${proof.reflectionHash}`, "");
        for (const key of ["wentWrong", "painPoints", "balanceHypotheses", "improvements", "doDifferently"])
          lines.push(`#### ${key}`, "", typeof proof.reflection[key] === "string" ? proof.reflection[key] :
            "```json\n" + JSON.stringify(proof.reflection[key], null, 2) + "\n```", "");
      }
    }
    const filename = path.join(dir, "digest.md"), staging = filename + "." + crypto.randomUUID() + ".writing";
    try { await fs.writeFile(staging, lines.join("\n"), { flag: "wx", mode: 0o600 }); await fs.rename(staging, filename); }
    finally { await fs.rm(staging, { force: true }); }
    return { file: filename };
  } finally { await release(); }
}
async function main(argv) {
  const original = [...argv];
  const usage = "node campaign.cjs init --dir .test-work/CAMPAIGN --player sol=gpt-6.2-sol --player sonnet=claude-sonnet-5.5 [--provider sdk|acp]\n" +
    "node campaign.cjs next --dir D --scenario skirmish|relic-run --a sol --b sonnet [--defender a|b --seed 1573 --budget 125 --play-minutes 40 --debrief-minutes 5 --heap-mb 12288 --officers decision1+luna --decision-auth-root DIR --require-captain-orders --briefing FILE --briefing-a FILE --briefing-b FILE --detach]\n" +
    "node campaign.cjs resume --dir D [--require-captain-orders]\nnode campaign.cjs finalize --dir D --reason TEXT\n" +
    "node campaign.cjs status|digest --dir D\n" +
    "--briefing is UTF-8 experimental coaching applied to both sides; --briefing-a and --briefing-b append side-specific text. Each side is limited to 4000 characters; resume uses the original briefing.\n" +
    "Use --detach for shell-independent next (output: D/runner.log), or launch under nohup/setsid. Register a watcher/backstop first.\n" +
    "SIGINT/SIGTERM leaves an interrupted, resumable game. Resume keeps original ports, sessions and deadlines; stop surviving owners explicitly. Finalize records only durable debriefs; pending stays pending.\n" +
    "--require-captain-orders checks both accepted first post-deployment planning seals. Missing explicit captain orders stops an unfinished experiment (captain_orders_missing), with private same-session blocker debriefs; no live coaching. The policy persists across resume.";
  if (argv.includes("--help")) return console.log(usage);
  const action = argv.shift(), options = {}, players = Object.create(null);
  const allowed = action === "init" ? ["dir", "player", "provider"] : action === "next" ?
    ["dir", "scenario", "a", "b", "defender", "seed", "budget", "play-minutes", "debrief-minutes", "heap-mb", "officers", "decision-auth-root", "require-captain-orders", "briefing", "briefing-a", "briefing-b", "detach"] :
      action === "resume" ? ["dir", "require-captain-orders"] : action === "finalize" ? ["dir", "reason"] : ["dir"];
  while (argv.length) {
    const key = argv.shift();
    if (key === "--require-captain-orders" && ["next", "resume"].includes(action)) {
      if (options["require-captain-orders"]) throw fail("Repeated option: " + key);
      options["require-captain-orders"] = true; continue;
    }
    if (key === "--detach" && action === "next") {
      if (options.detach) throw fail("Repeated option: " + key);
      options.detach = true; continue;
    }
    if (!key.startsWith("--") || !allowed.includes(key.slice(2)) || !argv.length) throw fail(usage);
    const value = argv.shift();
    if (key === "--player") {
      const equal = value.indexOf("="), id = value.slice(0, equal);
      if (equal < 1 || Object.hasOwn(players, id)) throw fail("Use unique --player name=model entries.");
      players[id] = value.slice(equal + 1);
    } else {
      if (Object.hasOwn(options, key.slice(2))) throw fail("Repeated option: " + key);
      options[key.slice(2)] = value;
    }
  }
  if (!options.dir) throw fail(usage);
  if (action === "init") return console.log(JSON.stringify(await initialize({ dir: options.dir, players, provider: options.provider })));
  if (action === "status") return console.log(JSON.stringify(await status(options.dir)));
  if (action === "digest") return console.log(JSON.stringify(await digest(options.dir)));
  if (action === "finalize") return console.log(JSON.stringify(await finalize(options)));
  if (!["next", "resume"].includes(action)) throw fail(usage);
  if (options.detach) {
    const dir = await directory(options.dir), logFile = path.join(dir, "runner.log");
    const output = await fs.open(logFile, "a", 0o600);
    try {
      const detachedArgs = original.map((arg, index) => {
        if (["--briefing", "--briefing-a", "--briefing-b"].includes(original[index - 1]))
          return path.resolve(process.cwd(), arg);
        return arg;
      });
      const child = require("node:child_process").spawn(process.execPath,
        [__filename, ...detachedArgs.filter(arg => arg !== "--detach")],
        { cwd: __dirname, detached: true, stdio: ["ignore", output.fd, output.fd] });
      await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
      child.unref();
      return console.log(JSON.stringify({ type: "campaign-detached", pid: child.pid, logFile }));
    } finally { await output.close(); }
  }
  const stop = new AbortController(), sigint = () => stop.abort("SIGINT"), sigterm = () => stop.abort("SIGTERM");
  process.once("SIGINT", sigint); process.once("SIGTERM", sigterm);
  try {
    const briefing = action === "next" ? await experimentalBriefings(options) : {};
    const game = action === "resume" ? await resume({ dir: options.dir,
      requireCaptainOrders: options["require-captain-orders"], signal: stop.signal }) :
      await next({ ...options, ...briefing, defenderSide: options.defender,
      seed: Number(options.seed ?? 1573), budget: Number(options.budget ?? 125),
      playMinutes: Number(options["play-minutes"] ?? 40), debriefMinutes: Number(options["debrief-minutes"] ?? 5),
      heapMB: Number(options["heap-mb"] ?? 12288), officers: options.officers,
      requireCaptainOrders: options["require-captain-orders"],
      decisionAuthRoot: options["decision-auth-root"], signal: stop.signal });
    console.log(JSON.stringify(game));
    if (game.phase === "failed") process.exitCode = 1;
  } finally { process.removeListener("SIGINT", sigint); process.removeListener("SIGTERM", sigterm); }
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code || "CAMPAIGN_FAILED", message: error.message })); process.exitCode = 1;
});
module.exports = { initialize, init: initialize, next, resume, finalize, status, digest };
