"use strict";
const facets = {
  objectivesAndDenial: "Retrieve qualified cargo; contest opposing extraction when delivered evidence supports it.",
  engagementTactics: "Review concentration, ranging, shield arcs, escorts and withdrawal before engagements.",
  loadoutRationale: "Survey sensors supply evidence; mobile capture hulls retrieve cargo; combat modules support denial.",
  situationalAwareness: "Assign approach sectors per fleet and review the enabled arc union.",
  reservePurpose: "Give reserves a purpose, commit condition and review point; unknown until fleet choice.",
  captainBriefings: "Brief each fleet on intent, tactics, SA, ROE and withdrawal at first planning.",
  intelPlan: "Use the fleet's sensors along planned approaches; review coverage before the first execution window.",
};
async function strategy(tools) {
  if (!tools.deployment_strategy) return null;
  const { briefingId } = await tools.deployment_strategy.call({ stage: "status" });
  await tools.deployment_strategy.call({ stage: "strategy", briefingId,
    ...facets });
  return tools.deployment_strategy.call({ stage: "status" });
}
async function fleetFit(tools, draft) {
  if (!tools.deployment_strategy) return null;
  await tools.deployment_strategy.call({ stage: "fleet_fit", draftId: draft.draftId, snapshotId: draft.snapshotId,
    rationale: "This chosen fleet assigns its sensor, drive and capture hardware to the evidence, retrieval and return roles in my strategy." });
  return tools.deployment_strategy.call({ stage: "status" });
}
module.exports = { strategy, fleetFit, facets };
