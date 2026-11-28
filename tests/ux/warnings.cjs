"use strict";

async function collectNotices(page) {
  return page.evaluate(() => {
    const candidates = document.querySelectorAll('[role="alert"],[role="status"],.prototype-warning,.context-note.warn,#commitState,[aria-invalid="true"]');
    const warningWords = /\b(PROTOTYPE|needs correction|invalid|failed|failure|SAVE BLOCKED|unsaved|not saved|could not save|save failed|collision|intersects)\b/i;
    return [...candidates].filter(el => !el.closest("[data-ux-harness]") && el.getClientRects().length &&
      getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none").flatMap(el => {
      const invalid = el.getAttribute("aria-invalid") === "true";
      const text = (invalid ? `Invalid field: ${el.getAttribute("aria-label") || el.closest("label")?.innerText || el.id}` : el.innerText || "").replace(/\s+/g, " ").trim();
      if (!text) return [];
      return [{ selector: el.id ? `#${el.id}` : el.getAttribute("role") ? `[role="${el.getAttribute("role")}"]` : `.${el.className.split(/\s+/).join(".")}`,
        role: el.getAttribute("role"), text, severity: invalid || el.matches('[role="alert"],.prototype-warning,.context-note.warn') || warningWords.test(text) ? "warning" : "status" }];
    });
  });
}

function checkWarnings(notices, expected = []) {
  if (!Array.isArray(expected) || expected.some(p => !(typeof p === "string" || p instanceof RegExp)))
    throw new TypeError("expect.warnings must be an array of strings or regular expressions");
  const matched = new Set();
  const warnings = notices.filter(n => n.severity === "warning").map(n => {
    const matches = expected.flatMap((p, i) => {
      if (p instanceof RegExp) p.lastIndex = 0;
      return (typeof p === "string" ? n.text.includes(p) : p.test(n.text)) ? [i] : [];
    });
    matches.forEach(i => matched.add(i));
    return { ...n, expected: !!matches.length, matchedBy: matches.map(i => String(expected[i])) };
  });
  const unexpected = warnings.filter(w => !w.expected), missing = expected.filter((_, i) => !matched.has(i)).map(String);
  const error = [unexpected.length ? "Undeclared player-visible warnings: " + unexpected.map(w => `${w.selector}: ${w.text}`).join(" | ") : "",
    missing.length ? "Expected warnings not shown: " + missing.join(", ") : ""].filter(Boolean).join("\n");
  return { warnings, missingWarnings: missing, error: error || null };
}

async function planDiagnostics(page) {
  return page.evaluate(() => {
    const s = window.__systemUI?.state;
    if (!s) return null;
    const failed = s.paths.filter(p => p.failure), bodyIds = new Set(failed.map(p => p.failure.bodyId));
    return { sealable: !document.querySelector("#roll").disabled, previewing: s.previewing, draftError: s.draftError,
      horizon: Number(document.querySelector("#forecastHorizon").value), start: s.previewResult?.start, end: s.previewResult?.end,
      ships: s.view.own.filter(ship => s.groups.some(g => g.shipIds.includes(ship.id))).map(ship => ({
        id: ship.id, name: ship.name, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer: ship.layer, acceleration: ship.acceleration,
        flight: s.groups.find(g => g.shipIds.includes(ship.id))?.flight })),
      failures: failed.map(p => ({ shipId: p.id, failure: p.failure, endpoint: p.points.at(-1), transitions: p.transitions })),
      recovery: s.orbitRecovery ? { transitLeg: s.orbitRecovery.index + 1, nodeId: s.orbitRecovery.nodeId,
        bodyName: s.orbitRecovery.bodyName, arrival: s.orbitRecovery.arrival, horizon: s.orbitRecovery.horizon } : null,
      bodies: s.view.bodies.filter(b => bodyIds.has(b.id)) };
  });
}

module.exports = { collectNotices, checkWarnings, planDiagnostics };
