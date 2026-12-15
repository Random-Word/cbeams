"use strict";
// Both station keeping and either circular orbital direction are ordinary
// capture frames. The tolerance remains a velocity residual, not an orbit cap.
function speedResidual(ship, target, body) {
  const x = ship.x - target.x, y = ship.y - target.y, r = Math.hypot(x, y);
  const vx = ship.vx - target.vx, vy = ship.vy - target.vy;
  const circular = r > 0 ? Math.sqrt(body.mu / r) : 0;
  const tx = r > 0 ? -y / r * circular : 0, ty = r > 0 ? x / r * circular : 0;
  return Math.min(Math.hypot(vx, vy), Math.hypot(vx - tx, vy - ty), Math.hypot(vx + tx, vy + ty));
}
function copyConditions(row) {
  return row == null ? null : { ...row,
    ...(row.relativeVelocity && { relativeVelocity: { ...row.relativeVelocity } }),
    ...(row.bodyVelocity && { bodyVelocity: { ...row.bodyVelocity } }),
    ...(row.conditions && { conditions: row.conditions.map(condition => ({ ...condition })) }) };
}
function captureReadiness(path, bodyId) {
  const approach = path?.captureApproach, matching = approach?.bodyId === bodyId;
  const regainedAt = matching ? approach.captureReady?.epoch ?? null : null;
  return { status: matching && Number.isFinite(regainedAt) && approach.final?.geometryMet === true &&
    approach.continuity?.lossCount === 0 ? "validated" : "not-established",
    bodyId, regainedAt, assessedThrough: matching ? approach.assessedThrough : null,
    final: matching ? copyConditions(approach.final) : null,
    continuity: matching && approach.continuity ? { ...approach.continuity,
      ...(approach.continuity.firstLoss && { firstLoss: copyConditions(approach.continuity.firstLoss) }) } : null,
    requirement: "capture geometry regained without later loss through forecast end" };
}
module.exports = { speedResidual, captureReadiness };
