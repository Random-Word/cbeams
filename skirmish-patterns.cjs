"use strict";
const path = require("node:path"), { randomBytes } = require("node:crypto");
const { atomicJSON, readJSON } = require("./durable-store.cjs");
const { createWorkshop } = require("./pattern-workshop.cjs");
const { playerBrief } = require("./system-player-run.cjs");
const { playerEnvironment } = require("./system-acp-player.cjs");
const { copilotSDK } = require("./officer-sdk.cjs");
const CaptainGate = require("./skirmish-captain-gate.cjs");

const sides = ["a", "b"], profileFile = "pattern-profiles.json";
const secret = () => randomBytes(24).toString("base64url");
const playBrief = "Tactical patterns are saved role kits, formations and standing orders. Your own authored revisions are in list_patterns/inspect_pattern. " +
  "Kits with launchable:false have no detachable slots. In assemble, optionally set ships[].deployFormed to an exact launchable revision and formation. " +
  "Slots must fit without overlap. Skirmish allows ±100 local km from the role's spawn radius, outside the defender body's surface; validate the fit. Otherwise arrive stowed and stage a sortie in planning. " +
  "inspect pattern state to track slots and stage recall or release. Lead captains can use delegated link orders; children use deterministic programs only.";

function playBriefing(base, note, requireCaptainOrders = false) {
  const text = [base, playBrief].filter(Boolean).join("\n");
  const fixed = requireCaptainOrders ? CaptainGate.briefing(text) : text;
  const available = CaptainGate.BRIEFING_LIMIT - fixed.length, label = "\nOwn workshop note: ";
  if (available < 0) throw Object.assign(new Error("Pattern match briefing exceeds the mission text limit before adding its workshop note."),
    { code: "SKIRMISH_CONFIGURATION" });
  return note && available > label.length ? text + label + note.slice(0, available - label.length) : text;
}

async function author({ dir, logDir, models, briefings, signal, createProvider = copilotSDK }) {
  const profiles = sides.map(side => ({ directory: path.join(dir, `library-${side}`),
    readCapability: secret(), workshopCapability: secret() }));
  const workshop = createWorkshop({ profiles, logDir });
  const costs = require("./fair-plans.js").MODULE_COSTS;
  const results = {};
  try {
    for (const [i, side] of sides.entries()) {
      signal?.throwIfAborted();
      const { workshopCapability } = profiles[i];
      const tools = workshop.authorTools({ capability: workshopCapability });
      const sessionDirectory = path.join(dir, `author-${side}`);
      const provider = createProvider({ model: models[side], namespace: "workshop", maxToolCalls: 16, operationTimeoutMs: 180000,
        sessionDirectory, environment: playerEnvironment, agentFile: path.join(__dirname, ".github/agents/cbeams-player.md") });
      const saved = [], errors = [], start = Date.now();
      const save = tools.save_pattern;
      tools.save_pattern = { ...save, mutating: true, async call(args) {
        try {
          const result = await save.call(args);
          saved.push(result);
          return result;
        } catch (error) {
          errors.push({ code: error.code, message: error.message, issues: error.issues });
          throw error;
        }
      } };
      let output;
      try {
        output = await provider.run({ publicBriefing: `${playerBrief}\n\n${briefings[side]}`,
          prompt: "This is your private workshop before the skirmish exists. Design one or more tactical patterns you might want to bring, " +
            "following your own extraction/denial plan, engagement tactics, fit and sensor coverage. Decide what every role does. " +
            "No particular tactic, kit or formation is required, and you need not deploy a pattern if it does not fit play. " +
            "A pattern can detach module kits from a carrier into relative formation slots; a permitted lead can direct children with link orders. " +
            "The closed save_pattern schema defines the available standing orders and geometry. Save each new pattern with expectedRevision:0. " +
            `Public module purchase costs: ${JSON.stringify(costs)}. After saving, leave a short private note on your intended use and tradeoffs for your in-match self.`,
          tools }, { signal });
        if (!saved.length) throw Object.assign(new Error(`${side.toUpperCase()} workshop finished without a saved pattern.`),
          { code: "PATTERN_AUTHOR_EMPTY" });
      } finally {
        try { await provider.close(); }
        finally {
          await atomicJSON(path.join(dir, `author-${side}.json`), { model: models[side], elapsedMs: Date.now() - start,
            saved, errors, calls: output?.metadata?.toolCalls, note: output?.text?.slice(0, 1000) });
        }
      }
      results[side] = { note: output.text?.slice(0, 1000) };
    }
    await atomicJSON(path.join(dir, profileFile), profiles.map(({ directory, readCapability }) => ({ directory, readCapability })));
    return { capabilities: Object.fromEntries(sides.map((side, i) => [side, profiles[i].readCapability])), results };
  } finally { await workshop.close(); }
}

async function hostProfiles(dir) {
  const profiles = await readJSON(path.join(dir, profileFile));
  // The host needs only read authority during play. Its workshop write tokens are never issued.
  return { profiles: profiles.map(row => ({ ...row, workshopCapability: secret() })) };
}
module.exports = { author, hostProfiles, playBriefing };
