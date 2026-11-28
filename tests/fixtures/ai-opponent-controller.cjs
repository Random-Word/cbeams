"use strict";
// A real child process exercising the ordinary runtime, with no model or network provider.
const Player = require("../../system-acp-player.cjs"), { playerBriefSections } = require("../../system-player-run.cjs");
const assert = require("node:assert/strict");
const stop = new AbortController(), abort = () => stop.abort();
process.once("SIGTERM", abort); process.once("SIGINT", abort);
const runtime = Player.playerRuntime(process.argv.at(-1), { provider: {
  async run({ tools, publicBriefing, prompt }) {
    if (publicBriefing) {
      assert.ok(publicBriefing.includes(playerBriefSections.intro) ||
        publicBriefing.includes(playerBriefSections.planning.split(". ")[0]));
      console.log("shared briefing verified");
    }
    const situation = await tools.situation.call({});
    if (situation.timeLimit) {
      assert.ok((publicBriefing + prompt).includes(String(situation.timeLimit)));
      console.log("time-limit briefing verified:", situation.timeLimit);
    }
    if (situation.orderCoverage && JSON.parse(prompt.split("\n")[0]).turn === 0) {
      await tools.continue_orders.call({ snapshotId: situation.snapshotId, briefingDeferral: "No captain provider configured.",
        hypotheses: [{ claim: "The opposing fleet may scout a gateway." }],
        hold: [{ shipIds: situation.orderCoverage.unaddressed, purpose: "Stand by for survey cue.", untilTurn: 1 }] });
      return { metadata: { sessionId: "fake-retained-b" } };
    }
    if (tools.deployment_strategy) {
      const strategy = await tools.deployment_strategy.call({ stage: "status" });
      await tools.deployment_strategy.call({ stage: "strategy", briefingId: strategy.briefingId,
        ...require("../helpers/deployment-strategy.cjs").facets });
    }
    const snapshotId = situation.snapshotId;
    const hulls = situation.orderCoverage?.unaddressed;
    const draft = tools.assemble ? await tools.assemble.call({ snapshotId, action: "use-current" }) :
      await tools.orders.call({ snapshotId, stage: true,
        ...(hulls?.length ? { changes: [{ hulls, actions: [{ action: "continue" }] }] } : {}) });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: situation.snapshotId });
    if (tools.deployment_strategy) await tools.deployment_strategy.call({ stage: "fleet_fit", draftId: draft.draftId,
      snapshotId: situation.snapshotId, rationale: "The unchanged full-budget template exercises the server-owned controller lifecycle." });
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: situation.snapshotId });
    return { metadata: { sessionId: "fake-retained-b" } };
  },
} });
(async () => {
  try {
    while (!stop.signal.aborted) {
      await runtime.step({ signal: stop.signal });
      await require("node:timers/promises").setTimeout(25, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally { await runtime.close(); }
})().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
