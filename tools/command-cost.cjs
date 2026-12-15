"use strict";
// node tools/command-cost.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { Pack, fixture, controller, deploy } = require("../agent-surface-audit.cjs");

async function measure(root, axes, separate) {
  const pack = new Pack(path.join(root, "capture"));
  const game = await fixture(root, { budget: 125, experiment: false });
  let player;
  try {
    player = await controller(pack, root, game, { experiment: false });
    await deploy(player, game);
    const ships = (await game.call("a")).own.filter(s => s.alive);
    const changes = Array.from({ length: axes }, (_, i) => ({
      hulls: ships.filter((_, n) => n % axes === i).map(s => s.id),
      actions: [{ action: "burn", heading: i * 2 * Math.PI / axes, power: .1, duration: 60 }],
    }));
    const state = await player.step("planning", "cost", async ({ call }) => {
      const { snapshotId } = await call("situation");
      let draftId;
      for (const batch of separate ? changes.map(change => [change]) : [changes]) {
        const draft = await call("orders", { snapshotId, ...(draftId ? { draftId } : {}), stage: true, changes: batch });
        draftId = draft.draftId;
        assert.ok(draftId);
      }
      const checked = await call("validate_draft", { snapshotId, draftId });
      assert.equal(checked.valid, true);
      await call("seal_draft", { snapshotId, draftId, briefAll: "Follow the assigned route. Report changes for review.",
        hypotheses: [{ claim: "The other fleet may take a different route." }] });
    });
    assert.equal(state.lastReceipt.action, "orders");
    const calls = pack.calls.filter(c => c.phase === "planning");
    return { axes, submission: separate ? "per group" : "batched", hulls: ships.length,
      calls: calls.length, beforeFirstEdit: calls.findIndex(c => c.tool === "orders" && c.resultType === "success"),
      rejected: calls.filter(c => c.resultType !== "success").length,
      argumentBytes: calls.reduce((n, c) => n + Buffer.byteLength(JSON.stringify(c.arguments)), 0),
      replyBytes: calls.reduce((n, c) => n + c.textBytes, 0) };
  } finally { await player?.close(); await game.close(); }
}

async function compare() {
  await fs.mkdir(".test-work", { recursive: true });
  const root = await fs.mkdtemp(path.resolve(".test-work/command-cost-"));
  try {
    const rows = [];
    for (const [axes, separate] of [[1, false], [3, false], [3, true]])
      rows.push(await measure(path.join(root, String(rows.length)), axes, separate));
    return { scope: "Scripted first planning seal, seed 1573, 125 points. SDK argument JSON and tool reply text only; no model, timing or outcome inference.", rows };
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
if (require.main === module) compare().then(result => console.log(JSON.stringify(result, null, 2)))
  .catch(error => { console.error(error); process.exitCode = 1; });
