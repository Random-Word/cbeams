"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { promisify } = require("node:util"), exec = promisify(require("node:child_process").execFile);
const { atomicJSON, readJSON, privateDirectory } = require("./durable-store.cjs");
const Player = require("./system-acp-player.cjs"), Match = require("./system-acp-match.cjs");
const Debrief = require("./system-player-run.cjs");
const difficulties = Object.freeze([
  { id: "easy", label: "Easy", model: "gpt-6.1-terra", modelName: "Terra 6.1", cost: "Lower cost" },
  { id: "normal", label: "Normal", model: "gpt-6.2-sol", modelName: "Sol 6.2", cost: "Standard cost" },
  { id: "hard", label: "Hard", model: "gemini-4-neon", modelName: "Neon 4", cost: "Higher cost" },
  { id: "expert", label: "Expert", model: "gpt-6.2-astra", modelName: "Astra 6.2", cost: "Highest cost" },
].map(Object.freeze));
const defaultDifficulty = "normal";
const models = Object.freeze([
  ...difficulties.map(({ model: id, modelName: name, cost }) => ({ id, name, cost })),
  { id: "gpt-6-luna", name: "Luna", cost: "Lower cost" },
  { id: "claude-sonnet-5.5", name: "Sonnet 5.5", cost: "Higher cost than Luna" },
].map(Object.freeze));
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
async function capability({ provider = process.env.CBEAMS_AI_PROVIDER || "sdk", disabled = process.env.CBEAMS_AI_OPPONENT === "0",
  runtime = async kind => {
    if (kind === "sdk") await require("./officer-sdk.cjs").installedRuntime();
    else await exec("copilot", ["--version"], { timeout: 10000 });
  }, environment = Player.playerEnvironment } = {}) {
  const reasons = [];
  if (disabled) reasons.push("AI launch is disabled by the server operator.");
  if (!["sdk", "acp"].includes(provider)) reasons.push("Configure CBEAMS_AI_PROVIDER as sdk or acp.");
  else try {
    await runtime(provider);
  } catch { reasons.push(provider === "sdk" ? "Pinned Copilot SDK/runtime is missing or unsupported; run npm ci on the server." :
    "Copilot ACP runtime is missing from the server PATH."); }
  try { await environment(); }
  catch { reasons.push("Copilot credentials are not configured; use gh auth login or configure COPILOT_GITHUB_TOKEN on the server."); }
  return { available: reasons.length === 0, provider, models, difficulties, defaultDifficulty, reason: reasons.join(" ") };
}
function resolveOpponent(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw fail("Expected match options.");
  const { aiDifficulty, aiModel } = options;
  const ai = options.controllers?.b === "ai";
  if (options.controllers?.a === "ai" || ai && (options.controllers.a !== "external" ||
      Object.keys(options.controllers).some(side => !["a", "b"].includes(side))))
    throw fail("AI commander is supported only as side B, against a human side A.");
  if (!ai) {
    if (aiDifficulty !== undefined || aiModel !== undefined)
      throw fail("AI difficulty and model are only for an AI commander on side B.");
    return null;
  }
  const chosen = difficulties.find(tier => tier.id === aiDifficulty);
  if (aiDifficulty !== undefined && !chosen)
    throw fail(`Choose aiDifficulty from: ${difficulties.map(tier => tier.id).join(", ")}.`);
  if (aiModel !== undefined && !models.some(model => model.id === aiModel))
    throw fail(`Choose aiModel from: ${models.map(model => model.id).join(", ")}.`);
  if (chosen && aiModel !== undefined && chosen.model !== aiModel)
    throw fail(`aiDifficulty "${chosen.id}" requires aiModel "${chosen.model}", not "${aiModel}".`);
  if (["engineProfile", "resumeFrom", "resumeStateHash", "resumeMigration"].some(key => options[key] !== undefined))
    throw fail("AI commander launch requires a new ordinary Relic Run match.");
  const tier = chosen || difficulties.find(tier => aiModel === undefined ? tier.id === defaultDifficulty : tier.model === aiModel);
  return { model: tier?.model ?? aiModel, difficulty: tier?.id ?? null };
}
function validate(options) {
  return resolveOpponent(options) !== null;
}
function createOpponents({ logDir, sourceRoot = __dirname, probe, supervisorOptions = {} }) {
  probe ||= async () => {
    const result = await capability();
    const relative = path.relative(path.resolve(sourceRoot), path.resolve(logDir));
    if (!relative || !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
      return { ...result, available: false, reason: [result.reason,
        "Set CBEAMS_LOG_DIR outside the source checkout before launching AI."].filter(Boolean).join(" ") };
    return result;
  };
  const root = path.join(path.resolve(logDir), "ai-opponents"), running = new Map(), errors = new Map();
  let closing = false;
  const directory = id => path.join(root, id);
  const safeCode = error => ["CAPTAIN_CONFIGURATION", "CAPTAIN_TRANSPORT", "CAPTAIN_ABORTED", "CAPTAIN_RESPONSE",
    "PLAYER_CONFIGURATION", "PLAYER_CONFLICT", "PLAYER_TRANSPORT", "PLAYER_HTTP", "PLAYER_INCOMPLETE",
    "STORE_PRIVATE", "STORE_LOCKED", "MATCH_CONFIGURATION", "MATCH_RUNNING", "AI_SERVER_ADDRESS"].includes(error?.code) ?
    error.code : "AI_SUPERVISOR";
  async function note(id, code) {
    errors.set(id, code);
    try { await atomicJSON(path.join(directory(id), "launch-error.json"), { code, at: new Date().toISOString() }); }
    catch { console.error("AI opponent recovery record unavailable:", id, code); }
  }
  function start(id) {
    if (closing || running.has(id)) return;
    const stop = new AbortController();
    const work = Match.supervise(directory(id), { ...supervisorOptions, signal: stop.signal, onEvent: supervisorOptions.onEvent || (() => {}) })
      .catch(error => note(id, safeCode(error)))
      .finally(() => running.delete(id));
    running.set(id, { stop, work });
  }
  return {
    capability: probe,
    async restore(url) {
      let entries;
      try { entries = await fs.readdir(root, { withFileTypes: true }); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
        const id = entry.name;
        try {
          const launch = await readJSON(path.join(directory(id), "launch.json"));
          const error = await readJSON(path.join(directory(id), "launch-error.json"), true);
          if (error) { errors.set(id, error.code); continue; }
          if (launch.url !== url) { errors.set(id, "AI_SERVER_ADDRESS"); continue; }
          const state = await Match.status(directory(id));
          if (!["complete", "blocked"].includes(state.phase) && state.defectStop?.stage !== "finished") start(id);
        } catch (error) { await note(id, safeCode(error)); }
      }
    },
    async create(options, createMatch, url) {
      const opponent = resolveOpponent(options);
      if (!opponent) return createMatch(options);
      if (closing) throw fail("Server is shutting down; start a game after restart.", 503);
      const available = await probe();
      if (!available.available) throw fail(available.reason || "AI runtime is unavailable.", 503);
      await privateDirectory(root);
      const { model, difficulty } = opponent, { aiModel, aiDifficulty, ...settings } = options;
      const made = await createMatch({ ...settings, controllers: { a: "external", b: "external" }, automatedSides: ["b"] });
      const dir = directory(made.matchId);
      await privateDirectory(dir);
      await atomicJSON(path.join(dir, "launch.json"), { matchId: made.matchId, model, difficulty, provider: available.provider, url });
      try {
        const credential = path.join(dir, "b-credential.json");
        await atomicJSON(credential, { ...made.players.b, matchId: made.matchId, url });
        const Skirmish = require("./skirmish-scenario.js");
        await Match.initialize({ dir, players: { b: credential }, model, provider: available.provider, ordinary: true, logDir,
          briefing: Skirmish.selected(settings) ? Skirmish.briefing("b",
            settings.defenderSide ?? "a", Skirmish.secureSkirmish(settings.scenario) ?
              { id: settings.scenario, ...Skirmish.parameters(settings) } : { id: settings.scenario }) : "" });
        start(made.matchId);
      } catch (error) { await note(made.matchId, safeCode(error)); }
      // The browser receives only A. B's credential never crosses the creation response.
      return { ...made, players: { a: made.players.a }, aiOpponent: await this.publicStatus(made.matchId) };
    },
    async publicStatus(id) {
      const dir = directory(id), launch = await readJSON(path.join(dir, "launch.json"), true);
      if (!launch) return null;
      const recovery = `Check server log at ai-opponents/${id}/b/controller.log inside the configured log directory. ` +
        "Repair runtime/authentication, then activate this status to retry." +
        (errors.get(id) === "AI_SERVER_ADDRESS" ? ` Restart the server at ${launch.url}.` : "");
      let state, proof = null;
      try {
        state = await Match.status(dir);
        if (await readJSON(path.join(dir, "b", "debrief.json"), true))
          proof = await Debrief.status({ playerFile: path.join(dir, "b", "player.json"), out: path.join(dir, "b", "debrief.json") });
      } catch (error) { errors.set(id, safeCode(error)); }
      const player = state?.players.b, category = player?.lastError?.diagnostic?.category;
      const ordinaryComplete = (player?.experiment ?? state?.experiment) !== true && player?.phase === "complete";
      const complete = ordinaryComplete || proof?.debriefStatus === "complete";
      const reason = complete ? null : errors.get(id) || (state?.phase === "blocked" || player?.phase === "blocked" ? safeCode(player?.lastError) : null);
      const retryable = !!state && errors.get(id) !== "AI_SERVER_ADDRESS" && !complete;
      const phase = complete ? "done" : reason ? "blocked" : player?.control.paused || player?.phase === "paused" ? "paused" :
        proof ? "debriefing" :
          player?.phase === "recovering" ? "recovering" : player?.phase === "waiting" ? "waiting" :
            player?.phase === "playing" ? "thinking" : "starting";
      const name = launch.model === "gpt-6.1-sol" ? "Sol 6.1" : models.find(model => model.id === launch.model)?.name || "AI";
      const difficulty = difficulties.find(tier => tier.id === launch.difficulty);
      return { model: launch.model, name, difficulty: difficulty?.id ?? null, difficultyLabel: difficulty?.label ?? null, state: phase,
        ...(reason ? { reason: ["authentication", "configuration", "dns", "timeout", "connectivity"].includes(category) ? category : reason.toLowerCase().replaceAll("_", " "),
          detail: reason, recovery: state ? recovery :
            "Controller initialization is incomplete. Preserve its local artifacts, repair server storage/runtime and start a new game." } : phase === "paused" ? { recovery } : {}),
        retryable,
        debriefStatus: ordinaryComplete ? "not_required" : proof?.debriefStatus || "not_started" };
    },
    async retry(id) {
      if (closing) throw fail("Server is shutting down.", 503);
      const dir = directory(id);
      if (!await readJSON(path.join(dir, "launch.json"), true)) throw fail("This match has no AI commander.", 404);
      if (errors.get(id) === "AI_SERVER_ADDRESS") throw fail("Restart the server at the AI controller's original port; its credential URL was not changed.", 409);
      if (!await readJSON(path.join(dir, "manifest.json"), true))
        throw fail("Controller initialization is incomplete; preserve its artifacts, repair server storage and start a new game.", 409);
      const state = await Match.status(dir);
      if (!errors.has(id) && state.phase !== "blocked" && !state.players.b.control.paused &&
          !["blocked", "paused"].includes(state.players.b.phase))
        throw fail("Only a blocked or paused controller needs recovery.", 409);
      const active = running.get(id);
      if (active) { active.stop.abort(); await active.work; }
      await Player.control(path.join(dir, "b"), { paused: false });
      await fs.rm(path.join(dir, "launch-error.json"), { force: true });
      errors.delete(id); start(id);
    },
    async close() {
      closing = true;
      const active = [...running.values()];
      for (const entry of active) entry.stop.abort();
      await Promise.all(active.map(entry => entry.work));
    },
  };
}
module.exports = { createOpponents, capability, validate, models, difficulties, defaultDifficulty };
