(function () {
  "use strict";
  const build = window.CBEAMS_BUILD;
  const basePath = window.CBEAMS_BUILD?.basePath || "";
  let match = null, pending = null;
  const label = () => document.getElementById("matchLogStatus");
  function status(text, bad = false) {
    label().textContent = text; label().classList.toggle("bad", bad);
    if (bad) {
      document.getElementById("recordingDetails").open = true;
      document.getElementById("operationDetails").open = true;
    }
  }
  async function post(route, data, token = build.token) {
    const response = await fetch(`${basePath}${route}`, { method: "POST", headers: {
      "Content-Type": "application/json", "X-Cbeams-Token": token,
    }, body: JSON.stringify({ ...data, buildId: build.id }), signal: AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Log save failed (${response.status}).`);
    return result;
  }
  async function finish(result) {
    if (!build) return;
    pending = result;
    try {
      await post(`/api/matches/${match.id}`, { phase: "complete", result }, match.token);
      pending = null;
      status(`Saved match ${match.id.slice(0, 8)} to disk`);
      if (match.path) label().title = match.path;
      document.getElementById("retryLogBtn").hidden = true;
    } catch (error) {
      status(`LOG NOT SAVED: ${error.message}. Inputs are on disk; keep this tab open and retry.`, true);
      document.getElementById("retryLogBtn").hidden = false;
    }
  }
  window.GameRecording = {
    enabled: !!build,
    async begin(plan) {
      if (!build) return;
      if (pending) throw new Error("Save the previous match log using Retry save before starting another match.");
      status("Saving match inputs...");
      try { match = await post("/api/matches", { plan }); }
      catch (error) { status(`LOG SAVE FAILED: ${error.message}`, true); throw error; }
      status(`Match ${match.id.slice(0, 8)}: recon inputs saved`);
      if (match.path) label().title = match.path;
    },
    async orders(orders) {
      if (!build) return;
      try { await post(`/api/matches/${match.id}`, { phase: "executing", orders }, match.token); }
      catch (error) { status(`ORDERS NOT SAVED: ${error.message}`, true); throw error; }
      status(`Match ${match.id.slice(0, 8)}: orders saved; executing`);
    },
    finish,
  };
  window.addEventListener("DOMContentLoaded", () => {
    document.getElementById("buildLabel").textContent = build ? `Build ${build.shortId}` : "File preview (unversioned)";
    document.getElementById("buildLabel").title = build ? `Source SHA-256: ${build.id}` : "Use node game-server.cjs for versioned builds and automatic disk logs.";
    status(build ? "Automatic disk logs enabled" : "Disk logging OFF — run node game-server.cjs", !build);
    if (build?.logDir) label().title = build.logDir;
    document.getElementById("retryLogBtn").addEventListener("click", () => { if (pending) finish(pending); });
  });
  window.addEventListener("beforeunload", event => {
    if (pending) { event.preventDefault(); event.returnValue = ""; }
  });
})();
