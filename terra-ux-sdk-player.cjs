"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { promisify } = require("node:util"), exec = promisify(require("node:child_process").execFile);
const { copilotSDK } = require("./officer-sdk.cjs");
const { atomicJSON, privateDirectory, readJSON, lock } = require("./durable-store.cjs");
const { call, hash, treeBytes, browserContract, artifactMonitor } = require("./terra-ux-browser.cjs");
const MODEL = "gpt-6.1-terra";
const fail = (code, message, recovery) => Object.assign(new Error(message), { code, recovery });
const schema = properties => ({ type: "object", properties, additionalProperties: false });
const number = { type: "number", minimum: 0 };
const text = { type: "string", minLength: 1, maxLength: 16000 };
const point = { x: number, y: number };
const empty = schema({});
const GAMEPLAY_TOOLS = Object.freeze(["screenshot", "move", "click", "key", "type", "read", "pain", "strategy", "fleet_fit", "end_batch"]);
const DEBRIEF_TOOLS = Object.freeze(["debrief_request", "submit_debrief"]);
// The shared bridge reserves the final admitted call for explicit completion; native operation timeouts remain independent.
const BATCH = "Work in one finite UI batch. Screenshots, reads, result pages, actions and admitted rejected calls share the total call allowance. The final call is reserved for ui-end_batch({}). Call ui-end_batch({}) when the subtask is finished or the non-completion allowance is spent, then reply with a one-line status. Yielding preserves unfinished, unsealed browser drafts; the host resumes this same conversation and browser. After Deploy or Seal, call ui-end_batch({}) and reply immediately; the host waits for the opponent and resolution. Never wait or poll for the opponent inside a batch.";
const PROMPTS = Object.freeze({
  first: "Play your own Relic Run expedition through the actual browser. Study the supplied full current briefing, author your strategy before choosing/editing hardware, then fit that exact fleet before Deploy. Decide your own plan. " + BATCH,
  next: "Continue from your current own browser state. " + BATCH,
  recovery: "The provider connection was interrupted. Inspect a fresh screenshot of your current own browser before acting. Do not repeat an uncertain click or submission; resolve any pending receipt through the visible UI. " + BATCH,
  closing: "Gameplay is stopped. Complete your authentic own request with the offline callbacks. Older screenshot images may now be omitted from your context by the model request's image limit; that omission is not evidence that a screenshot failed during play. Report screenshot tool errors and image/display failures you noticed at the time (including a missing or blank image even if the call succeeded); label any uncertain retrospective recollection as uncertain.",
});
const transient = error => error.code === "CAPTAIN_TRANSPORT" ||
  error.code === "CAPTAIN_ABORTED" && error.diagnostic?.category === "timeout";
function inside(file, root = process.cwd()) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(root) + path.sep)) throw fail("PLAYER_CONFIGURATION", "Use an owned harness path.");
  return resolved;
}
function playerContract(config = {}, now = Date.now()) {
  const budget = browserContract(config, now, true);
  const limits = { maxToolCalls: config.maxToolCalls ?? 16, operationTimeoutMs: config.operationTimeoutMs ?? 120000,
    gameplayInvocations: config.gameplayInvocations ?? 256, debriefInvocations: config.debriefInvocations ?? 24 };
  if (Object.values(limits).some(n => !Number.isSafeInteger(n) || n < 1) ||
      limits.maxToolCalls > 64 || limits.operationTimeoutMs > 120000 ||
      limits.gameplayInvocations > 256 || limits.debriefInvocations > 24)
    throw fail("PLAYER_CONFIGURATION", "Use finite UI operation/callback/invocation limits within the declared ceilings.");
  return { ...budget, limits };
}
async function createUIPlayer(config, injected = {}) {
  if (config.model && config.model !== MODEL) throw fail("PLAYER_CONFIGURATION", "This experiment explicitly requires gpt-6.1-terra.");
  if (!injected.createClient && (config.authorizedLaunch !== true || config.preparationOnly !== false))
    throw fail("PLAYER_CONFIGURATION", "Native UI players require separate explicit live launch authorization.");
  const browserRoot = inside(config.browserDir), root = inside(config.dir, browserRoot);
  const effectiveContract = playerContract(config), limits = effectiveContract.limits;
  const sourceRoot = path.resolve(config.sourceRoot || __dirname);
  require(path.join(sourceRoot, "dev-flags.cjs")).setDevFlags({ experiment: true });
  const bridge = require(path.join(sourceRoot, "system-player-run.cjs"));
  const contract = require(path.join(sourceRoot, "system-acp-player.cjs")).deploymentStrategyContract;
  const playerFile = inside(config.playerFile), player = await readJSON(playerFile);
  if (!["a", "b"].includes(player.side) || typeof player.matchId !== "string" ||
      typeof player.token !== "string" || !player.token) throw fail("PLAYER_CONFIGURATION", "Own player credential required.");
  const browserPlayer = await readJSON(path.join(browserRoot, "own.json"));
  if (hash(browserPlayer) !== hash(player)) throw fail("PLAYER_CONFIGURATION", "Browser profile and SDK player must own the same credential.");
  const playerSessionFile = path.join(browserRoot, "player-session.json");
  const operatorSessionFile = path.join(path.dirname(browserRoot), "operator", player.side + "-session.json");
  if (config.playerSessionFile && path.resolve(config.playerSessionFile) !== playerSessionFile ||
      config.operatorSessionFile && path.resolve(config.operatorSessionFile) !== operatorSessionFile)
    throw fail("PLAYER_CONFIGURATION", "Do not attach another profile's browser capability.");
  const playEnd = Date.parse(config.playDeadline), debriefEnd = Date.parse(config.debriefDeadline);
  const receiverId = `ui:${player.matchId}:${player.side}`;
  const environment = injected.environment || (async ({ signal }) => ({
    COPILOT_GITHUB_TOKEN: (await exec("gh", ["auth", "token", "--hostname", "github.com"], { signal, timeout: 10000 })).stdout.trim(),
  }));
  const browser = injected.browser || {
    action: input => call(playerSessionFile, input),
    operate: input => call(operatorSessionFile, input),
    briefing: () => readJSON(path.join(browserRoot, "briefing.json")),
    observation: () => readJSON(path.join(browserRoot, "last-own-observation.json"), true),
    stop: () => readJSON(path.join(browserRoot, "stop.json"), true),
    accepted: () => readJSON(path.join(browserRoot, "accepted.json"), true),
  };
  await privateDirectory(root);
  const unlock = await lock(root);
  const stateFile = path.join(root, "ui-sdk-player.json"), saved = await readJSON(stateFile, true);
  const personaFile = path.join(__dirname, ".github/agents/cbeams-ui-player.md");
  const personaHash = crypto.createHash("sha256").update(await fs.readFile(personaFile)).digest("hex");
  const identity = { protocol: "terra-ui-sdk/1", model: MODEL, receiverId,
    credentialHash: crypto.createHash("sha256").update(JSON.stringify(player)).digest("hex"),
    sourceRoot, browserRoot, personaHash, limits, playDeadline: config.playDeadline, debriefDeadline: config.debriefDeadline };
  if (config.gameplayMinutes !== undefined || config.debriefMinutes !== undefined)
    identity.experimentBudget = { gameplayMinutes: effectiveContract.gameplayMinutes, debriefMinutes: effectiveContract.debriefMinutes };
  if (saved && JSON.stringify(saved.identity) !== JSON.stringify(identity)) {
    await unlock(); throw fail("PLAYER_CONFIGURATION", "Resume the original side, source, persona, model and absolute budgets.");
  }
  const state = saved || { identity, phase: "playing", nativeSessionId: null, invocations: 0, lastInvocation: null };
  state.playerContract = effectiveContract;
  const resources = artifactMonitor();
  let closed = false, closing, running, operation, provider, stopReason = null, monitor, lastResourceAt = 0, batchEnded = false;
  const screenshots = new Map();
  const persist = () => atomicJSON(stateFile, state);
  const current = async () => {
    const value = await browser.stop();
    return value?.reason || (Date.now() >= playEnd ? "time_limit" : null);
  };
  async function stopUI(reason) {
    stopReason ||= reason;
    try { await browser.operate({ action: "stop", reason: stopReason }); return true; }
    catch {
      state.stopDeliveryFailed = true; await persist();
      return !!await browser.stop();
    }
  }
  async function prepareCloseout(reason) {
    await stopUI(reason);
    try { return await bridge.status({ playerFile }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const observation = await browser.observation();
    return bridge.prepare({ playerFile, lastObservation: observation,
      terminalReason: observation?.phase === "complete" ? "complete" :
        reason === "time_limit" ? "time_limit" : ["opponent_stopped", "operator-shutdown"].includes(reason) ?
          "opponent_stopped" : "error",
      errorCode: /^[A-Z_]{1,64}$/.test(reason) ? reason : null });
  }
  function scoped(fn, gameplay = true) {
    return async (args, context) => {
      if (closed || context.signal.aborted) throw fail("PLAYER_PLAY_ENDED", "This invocation ended; no UI action was issued.");
      if (!context.sessionId || context.receiverId !== receiverId)
        throw fail("PLAYER_CONFIGURATION", "A callback must belong to this original private native session.");
      if (state.nativeSessionId && state.nativeSessionId !== context.sessionId)
        throw fail("PLAYER_CONFIGURATION", "The original native conversation identity changed.");
      if (!state.nativeSessionId) { state.nativeSessionId = context.sessionId; await persist(); }
      if (gameplay && (state.phase !== "playing" || await current()))
        throw fail("PLAYER_PLAY_ENDED", "Gameplay stopped. Return control for offline debrief.");
      if (gameplay && batchEnded)
        throw fail("PLAYER_BATCH_ENDED", "This UI batch was explicitly ended; no further UI action was issued.",
          "Reply with a one-line status now. The host resumes the same browser and conversation; do not repeat or submit an action.");
      if (!gameplay && (state.phase !== "closing" || Date.now() >= debriefEnd))
        throw fail("PLAYER_PLAY_ENDED", "The original offline debrief allowance is closed.");
      try { return await fn(args, context); }
      catch (error) {
        if (/^(PLAYER_|CAPTAIN_)|^DEBRIEF_INVALID$/.test(error.code || "")) throw error;
        throw fail("PLAYER_UI_ACTION", error.code || "Visible UI action failed.",
          "Do not repeat an uncertain click. Inspect the next screenshot or return control for host reconciliation.");
      }
    };
  }
  const act = input => browser.action(input);
  const tools = {
    screenshot: { description: "See the actual own browser viewport as a 1920x1080 image. Pointer coordinates must come from your latest screenshot of the current state; older images may later be omitted from model requests, so capture a fresh one instead of recalling an earlier image.",
      inputSchema: empty, call: scoped(async () => {
        const shot = await act({ action: "screenshot" });
        const file = inside(shot.file, browserRoot), info = await fs.lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 ** 2 ||
            !/^screen-\d+\.png$/.test(path.basename(file)) || shot.width !== 1920 || shot.height !== 1080)
          throw fail("PLAYER_CONFIGURATION", "Screenshot must be a bounded own viewport PNG.");
        screenshots.set(shot.screenshotId, file);
        return { screenshotId: shot.screenshotId, width: shot.width, height: shot.height };
      }), binary: async (value, { signal }) => {
        signal.throwIfAborted();
        const data = await fs.readFile(screenshots.get(value.screenshotId));
        if (data.length < 24 || data.readUInt32BE(16) !== 1920 || data.readUInt32BE(20) !== 1080 ||
            data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
          throw fail("PLAYER_CONFIGURATION", "Screenshot dimensions or PNG signature differ.");
        return [{ type: "image", mimeType: "image/png", data: data.toString("base64") }];
      } },
    move: { description: "Move the pointer, drag between screenshot coordinates, or scroll at a screenshot point. No targeting coordinates are supplied by the host.",
      inputSchema: { ...schema({ ...point, mode: { type: "string", enum: ["move", "drag", "scroll"] },
        toX: number, toY: number, dy: { type: "number" }, dx: { type: "number" },
        modifiers: { type: "array", items: { type: "string", enum: ["Shift", "Control", "Meta", "Alt"] }, maxItems: 3 } }),
      required: ["x", "y", "mode"] }, call: scoped(args => act({ ...args, action: args.mode })) },
    click: { description: "Click the current own screenshot coordinate. Selection is not targeting or commitment.",
      inputSchema: { ...schema({ ...point, button: { type: "string", enum: ["left", "right"] },
        double: { type: "boolean" }, modifiers: { type: "array", items: { type: "string" }, maxItems: 3 } }),
      required: ["x", "y"] }, call: scoped(args => act({ ...args, action: "click" })) },
    key: { description: "Press an ordinary game/text-entry key or supported chord; no browser chrome or native tools.",
      inputSchema: { ...schema({ key: { type: "string", minLength: 1, maxLength: 80 } }), required: ["key"] },
      call: scoped(args => act({ action: "key", key: args.key })) },
    type: { description: "Insert literal text into the currently focused visible input.",
      inputSchema: { ...schema({ text: { type: "string", maxLength: 4000 } }), required: ["text"] },
      call: scoped(args => act({ action: "type", text: args.text })) },
    read: { description: "Read only the own browser's rendered accessibility content. No hidden state, files, source or arbitrary DOM paths.",
      inputSchema: empty, resultBytes: 16384, call: scoped(() => act({ action: "read" })) },
    pain: { description: "Record an observed interface problem with the actual step and your screenshot ID. Distinguish experienced behavior from guesses.",
      inputSchema: { ...schema({
        phase: { type: "string", enum: ["assembly", "mission", "flight", "intel", "commit", "other"] },
        ...Object.fromEntries(["task", "step", "expected", "actual"].map(key =>
          [key, { type: "string", minLength: 1, maxLength: 2000 }])),
        screenshotId: { type: "integer", minimum: 1 },
      }), required: ["phase", "task", "step", "expected", "actual", "screenshotId"] },
      call: scoped(args => act({ ...args, action: "pain" })) },
    strategy: { description: "Record YOUR strategy after studying the supplied current public rules/objective/resources/geometry, before any assembly edits or catalogue choice. State intended winning approach, needed hardware roles and risks/fallbacks. No prescribed tactic.",
      inputSchema: { ...schema({ text }), required: ["text"] }, call: scoped(async (args, context) => {
        const ready = await act({ action: "ready" });
        return browser.operate({ action: "record", kind: "strategy", text: args.text,
          author: "same-player-context", contextId: context.sessionId, briefingHash: ready.briefingHash });
      }) },
    fleet_fit: { description: "Record YOUR rationale for the exact CURRENT rendered fleet before Deploy: strategy fit, full public spend, capabilities, limitations and tradeoffs. Changing the fleet requires a fresh rationale.",
      inputSchema: { ...schema({ text }), required: ["text"] }, call: scoped(async (args, context) => {
        const ready = await act({ action: "ready" });
        return browser.operate({ action: "record", kind: "fleetFit", text: args.text,
          author: "same-player-context", contextId: context.sessionId, briefingHash: ready.briefingHash });
      }) },
    end_batch: { description: "End this finite UI work batch, then reply immediately. Harmless host completion only: preserves unsealed drafts, issues no game command and never Deploys or Seals. The final call is reserved for ui-end_batch({}).",
      completion: true, inputSchema: empty, call: scoped(async () => {
        batchEnded = true;
        return { batchStatus: "yielded", gameCommandIssued: false,
          next: "Reply with a one-line status now. The host may resume this same conversation and browser with unfinished drafts unchanged." };
      }) },
  };
  const closingTools = {
    debrief_request: { description: "Read your persisted own offline reflection request and full required schema.",
      inputSchema: empty, resultBytes: 16384, call: scoped(async () => (await bridge.status({ playerFile })).request, false) },
    submit_debrief: { description: "Persist your complete authentic same-conversation reflection. All required sections and three priorities are mandatory.",
      completion: true, inputSchema: { ...schema({ reflection: { type: "object" } }), required: ["reflection"] },
      call: scoped(async ({ reflection }) => {
        const result = await bridge.submit({ playerFile, reflection });
        return { debriefStatus: result.debriefStatus, reflectionHash: result.reflectionHash };
      }, false) },
  };
  async function ensureProvider() {
    if (provider) return;
    const runtimeDir = path.join(root, "runtime"); await privateDirectory(runtimeDir);
    provider = copilotSDK({ model: MODEL, agentFile: personaFile, namespace: "ui",
      sessionDirectory: path.join(root, "native"), maxToolCalls: limits.maxToolCalls,
      operationTimeoutMs: limits.operationTimeoutMs,
      createClient: injected.createClient, runtimeInfo: injected.runtimeInfo,
      environment: async budget => ({ ...await environment(budget), TMPDIR: runtimeDir }) });
  }
  async function step() {
    if (closed) throw fail("PLAYER_PLAY_ENDED", "The UI controller has been closed.");
    if (running) throw fail("STORE_LOCKED", "One original native invocation at a time.");
    running = (async () => {
      const reason = await current();
      if (reason && state.phase === "playing") { await prepareCloseout(reason); state.phase = "closing"; await persist(); }
      if (state.phase === "playing" && (state.gameplayInvocations || 0) >= limits.gameplayInvocations) {
        await prepareCloseout("UI_INVOCATION_LIMIT"); state.phase = "closing"; await persist();
      }
      if (state.phase === "closing" && (state.debriefInvocations || 0) >= limits.debriefInvocations) {
        state.phase = "blocked"; await persist(); return bridge.status({ playerFile });
      }
      if (state.phase === "complete") return bridge.status({ playerFile });
      if (Date.now() >= debriefEnd) { await prepareCloseout(reason || "time_limit"); return bridge.status({ playerFile }); }
      if (state.phase === "blocked") throw fail("PLAYER_CONFIGURATION", "Original runtime requires operator repair; do not create a replacement.");
      let briefing;
      if (state.phase === "playing") {
        briefing = await browser.briefing();
        const readiness = await act({ action: "ready" });
        if (readiness.side !== player.side)
          throw fail("PLAYER_CONFIGURATION", "The private browser is attached to a different player.");
        if (briefing.playerBrief !== bridge.playerBrief || !contract ||
            hash(briefing.deploymentStrategyContract) !== hash(contract) ||
            briefing.publicRules?.deploymentBudgetPolicy !== "exact-v1" || briefing.publicRules?.budget !== 125)
          throw fail("PLAYER_CONFIGURATION", "Require current shared rules/strategy contract and exact-v1/125 before any native request.");
      }
      await ensureProvider();
      operation = new AbortController();
      const invocation = operation, active = () => operation === invocation && !closed && !invocation.signal.aborted;
      const end = state.phase === "playing" ? playEnd : debriefEnd;
      const timer = setTimeout(() => invocation.abort(), Math.max(1, end - Date.now()));
      monitor = setInterval(async () => {
        if (!active()) return;
        try {
          if (state.phase === "playing" && await current()) invocation.abort();
          if (!active()) return;
          if (Date.now() - lastResourceAt >= 5000) {
            lastResourceAt = Date.now();
            const disk = await fs.statfs(root);
            const bytes = await treeBytes(browserRoot);
            if (!active()) return;
            const warning = resources.sample({ bytes });
            if (warning) { state.resourceWarning = warning; await persist(); }
            if (disk.bavail * disk.bsize < 2 * 1024 ** 3) {
              state.operatorStop = "UI_RESOURCE_FLOOR"; stopReason ||= "UI_RESOURCE_FLOOR";
              await stopUI(stopReason); invocation.abort();
            }
          }
          const control = await readJSON(path.join(root, "stop-request.json"), true);
          if (active() && control?.stop) { stopReason ||= control.reason || "opponent_stopped"; invocation.abort(); }
        } catch { if (active()) { stopReason ||= "UI_MONITOR_FAILED"; invocation.abort(); } }
      }, 250);
      try {
        const closingPhase = state.phase === "closing";
        const counter = closingPhase ? "debriefInvocations" : "gameplayInvocations";
        state[counter] = (state[counter] || 0) + 1; await persist();
        batchEnded = false;
        const result = await provider.run({
          receiverId, tools: closingPhase ? closingTools : tools,
          publicBriefing: closingPhase ? bridge.debriefBrief : JSON.stringify(briefing),
          prompt: closingPhase ? `${bridge.debriefBrief}\n${PROMPTS.closing}` :
            `${state.recovery ? PROMPTS.recovery : state.invocations === 0 ? PROMPTS.first : PROMPTS.next}\nThis invocation allows ${limits.maxToolCalls} total admitted calls, including the reserved ui-end_batch({}) completion. Follow remainingToolCalls and remainingNonCompletionCalls in tool results/errors.`,
        }, { signal: operation.signal });
        if (state.nativeSessionId && result.metadata.sessionId !== state.nativeSessionId)
          throw fail("PLAYER_CONFIGURATION", "The native session identity changed.");
        if (!closingPhase && !batchEnded && !await current())
          throw fail("PLAYER_BATCH_INCOMPLETE", "The native response ended without explicit ui-end_batch({}); no batch completion was inferred.",
            "Gameplay is stopped for same-conversation offline debrief. Future UI batches must call ui-end_batch({}) before replying.");
        state.nativeSessionId = result.metadata.sessionId; state.invocations++;
        state.recovery = null;
        state.lastInvocation = result.metadata;
        if (result.text) {
          const notes = path.join(root, "native-notes"); await privateDirectory(notes);
          await atomicJSON(path.join(notes, String(state.invocations).padStart(4, "0") + ".json"), {
            sessionId: state.nativeSessionId, phase: state.phase, text: result.text,
            meaning: "Original own-context prose, not a closeout proof.",
          });
        }
        if (closingPhase && (await bridge.status({ playerFile })).debriefStatus === "complete") state.phase = "complete";
        await persist();
        return result;
      } catch (error) {
        state.lastError = { code: error.code || "PLAYER_INTERNAL", diagnostic: error.diagnostic || null };
        const ended = await current();
        if (state.phase === "playing" && (ended || stopReason)) {
          await prepareCloseout(ended || stopReason); state.phase = "closing";
        } else if (state.phase === "playing" && error.code === "PLAYER_BATCH_INCOMPLETE") {
          await prepareCloseout(error.code); state.phase = "closing";
        } else if (transient(error)) {
          const previous = state.recovery?.phase === state.phase ? state.recovery.consecutiveFailures : 0;
          const failures = previous + 1;
          if (failures >= 3 && state.phase === "playing") {
            await prepareCloseout("UI_PROVIDER_FAILED"); state.phase = "closing";
            state.recovery = { phase: "closing", consecutiveFailures: 0, retryAt: Date.now() + 1000 };
          } else if (failures >= 3) {
            state.phase = "blocked"; state.recovery = null;
          } else state.recovery = { phase: state.phase, consecutiveFailures: failures,
            retryAt: Date.now() + Math.min(60, 2 ** (failures - 1)) * 1000 };
        } else {
          const proof = await prepareCloseout(state.phase === "playing" ? "UI_PROVIDER_FAILED" : stopReason || "opponent_stopped");
          state.phase = proof.debriefStatus === "complete" ? "complete" : "blocked";
        }
        await persist();
        if (state.phase === "complete") return bridge.status({ playerFile });
        throw error;
      } finally { clearTimeout(timer); clearInterval(monitor); monitor = undefined; operation = undefined; }
    })();
    try { return await running; } finally { running = undefined; }
  }
  async function run() {
    try {
      while (!closed && state.phase !== "complete" && state.phase !== "blocked" && Date.now() < debriefEnd) {
        try { await step(); }
        catch (error) {
          if (!(state.recovery && transient(error)) &&
              !(state.phase === "closing" && (transient(error) || ["CAPTAIN_ABORTED", "PLAYER_PLAY_ENDED", "PLAYER_BATCH_INCOMPLETE"].includes(error.code))))
            throw error;
          while (!closed && state.recovery?.retryAt > Date.now() && Date.now() < debriefEnd)
            await new Promise(resolve => setTimeout(resolve, Math.min(250, state.recovery.retryAt - Date.now())));
        }
        if (state.phase === "playing" && browser.accepted) {
          const accepted = await browser.accepted();
          if (accepted?.submitted) {
            while (!closed && !await current() && Date.now() < playEnd) {
              const next = await browser.accepted();
              if (!next?.submitted || next.boundaryId !== accepted.boundaryId) break;
              await new Promise(resolve => setTimeout(resolve, 250));
            }
          }
        }
      }
      try { return await bridge.status({ playerFile }); } catch { return { debriefStatus: "pending", phase: state.phase }; }
    } finally { await close(); }
  }
  async function close(reason = "opponent_stopped") {
    if (closing) return closing;
    closed = true; stopReason ||= reason; operation?.abort();
    closing = (async () => {
      try {
        await stopUI(stopReason);
        try { await provider?.close(); }
        finally { await running?.catch(() => {}); }
      } finally {
        try { await prepareCloseout(stopReason); }
        finally { clearInterval(monitor); await unlock(); }
      }
    })();
    return closing;
  }
  try { await persist(); }
  catch (error) { await unlock(); throw error; }
  return { step, run, close, state,
    async stop(reason = "opponent_stopped") {
      const ok = await stopUI(reason); operation?.abort();
      return { ok, ...(ok ? {} : { code: "UI_STOP_UNCONFIRMED" }) };
    },
    prepare: () => prepareCloseout(stopReason || "opponent_stopped"),
    gameplayToolNames: [...GAMEPLAY_TOOLS], debriefToolNames: [...DEBRIEF_TOOLS] };
}
async function recoverDebrief(config) {
    const root = inside(config.dir), unlock = await lock(root);
    try {
      const stateFile = path.join(root, "ui-sdk-player.json"), state = await readJSON(stateFile);
      const native = await readJSON(path.join(root, "native/session.json"));
      require(path.join(path.resolve(config.sourceRoot), "dev-flags.cjs")).setDevFlags({ experiment: true });
      const bridge = require(path.join(path.resolve(config.sourceRoot), "system-player-run.cjs"));
      const proof = await bridge.status({ playerFile: inside(config.playerFile) });
      if (proof.debriefStatus === "complete") return proof;
      if (Date.now() >= Date.parse(state.identity.debriefDeadline) ||
          !native.sessionId || native.receiverId !== state.identity.receiverId || native.model !== MODEL ||
          state.nativeSessionId && native.sessionId !== state.nativeSessionId)
        throw fail("PLAYER_CONFIGURATION", "Recover only the original native context within its unchanged offline allowance.");
      state.nativeSessionId = native.sessionId; state.phase = "closing";
      await atomicJSON(path.join(root, "stop-request.json"), { stop: false, recoveredOfflineAt: Date.now() });
      await atomicJSON(stateFile, state);
      return proof;
    } finally { await unlock(); }
}
if (require.main === module) (async () => {
  const [command, filename] = process.argv.slice(2), config = await readJSON(inside(filename));
  if (command === "stop") {
    await atomicJSON(path.join(inside(config.dir), "stop-request.json"), { stop: true, reason: "opponent_stopped", at: Date.now() });
    console.log(JSON.stringify({ stopRequested: true })); return;
  }
  if (command === "recover-debrief") await recoverDebrief(config);
  else if (command !== "run") throw fail("PLAYER_CONFIGURATION", "Use run CONFIG, stop CONFIG or recover-debrief CONFIG.");
  const player = await createUIPlayer(config);
  const stop = () => player.close().catch(() => { process.exitCode = 1; });
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  const result = await player.run();
  console.log(JSON.stringify({ debriefStatus: result.debriefStatus, phase: player.state.phase }));
})().catch(error => {
  console.error(JSON.stringify({ code: error.code || "PLAYER_INTERNAL", diagnostic: error.diagnostic || null }));
  process.exitCode = 1;
});
module.exports = { createUIPlayer, recoverDebrief, MODEL, GAMEPLAY_TOOLS, DEBRIEF_TOOLS, PROMPTS, playerContract };
