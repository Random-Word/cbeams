"use strict";

const consentMode = mode => mode === "burn" || mode === "coast" || mode === "strike";
const isImpact = code => code === "PREDICTED_SURFACE_IMPACT" || code === "EXPECTED_SURFACE_LOSS";

function consentLeg(ship, at, flight = ship.flight, progress = ship.flightProgress, intercept = ship.interceptPlan) {
  if (!flight || progress?.status === "complete" || progress?.status === "failed") return null;
  const sequence = flight.mode === "sequence", leg = sequence ? flight.legs[progress?.index ?? 0] : flight;
  if (!leg?.impactBodyId || !consentMode(leg.mode) || leg.mode === "strike" && intercept?.execution?.terminalReason) return null;
  const start = sequence ? progress?.startedAt ?? flight.startedAt : flight.startedAt;
  const duration = leg.mode === "strike" ? Math.min(leg.timeout ?? Infinity, leg.horizon ?? Infinity) :
    leg.duration ?? leg.timeout ?? Infinity;
  return at >= (start ?? at) + duration ? null : leg;
}

function waived(ship, bodyId, at, guidance) {
  return ship.systems?.surfaceAvoidance === false || bodyId != null &&
    consentLeg(ship, at, guidance?.flight, guidance?.progress, guidance?.interceptPlan)?.impactBodyId === bodyId;
}

function stripConsent(flight) {
  if (!flight) return flight;
  if (flight.mode === "sequence") {
    if (!flight.legs.some(leg => leg.impactBodyId !== undefined)) return flight;
    return { ...flight, legs: flight.legs.map(stripConsent) };
  }
  if (flight.impactBodyId === undefined) return flight;
  const { impactBodyId, ...rest } = flight;
  return rest;
}

module.exports = { consentMode, consentLeg, waived, isImpact, stripConsent };
