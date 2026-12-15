(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SystemCaptainDraft = factory();
})(globalThis, function () {
  "use strict";
  const offline = "Captain compiler unavailable. Presets and manual programs still work.";
  function blocker(ship, program) {
    if (ship?.officerRouting?.mode === "deterministic-only") return "This hull accepts local deterministic programs only.";
    if (ship?.officerRouting?.available?.conversation !== true || ship.officerRouting.available.planningCompiler === false)
      return offline;
    if (program?.mode === "hold") return "Choose an active captain posture before compiling.";
    return "";
  }
  function wait(signal) {
    return new Promise(resolve => {
      function finish() { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); }
      const timer = setTimeout(finish, 650);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
  function compilation({ scope, request, apply, changed, failed, pause = wait }) {
    const jobs = new Map();
    const current = job => jobs.get(job.input.shipId) === job && scope(job.input.shipId, job.selectedOnly) === job.scope;
    function cancel(id) {
      const job = jobs.get(id);
      if (!job) return;
      jobs.delete(id);
      job.stop.abort();
      changed(id);
    }
    return {
      status: id => jobs.get(id)?.status,
      cancel,
      sync() {
        for (const [id, job] of jobs) if (!current(job)) cancel(id);
      },
      async start(input, { selectedOnly = true } = {}) {
        const key = scope(input.shipId, selectedOnly);
        if (key == null) return;
        cancel(input.shipId);
        const job = { input, scope: key, selectedOnly, stop: new AbortController(), status: { pending: true } };
        jobs.set(input.shipId, job);
        changed(input.shipId);
        try {
          while (current(job)) {
            const result = await request(input, job.stop.signal);
            if (!current(job)) return;
            if (result.status === "compiling") {
              await pause(job.stop.signal);
              continue;
            }
            if (result.status !== "compiled" || !result.program?.compiled || result.shipId !== input.shipId)
              throw Object.assign(new Error("Compilation failed. Revise the orders or use a preset."), { code: result.error?.code });
            apply(input.shipId, result.program, input);
            return;
          }
        } catch (error) {
          if (current(job)) {
            job.status = error.code === "CAPTAIN_COMPILE_UNAVAILABLE" ?
              { error: offline, unavailable: true } : { error: error.message };
            failed?.(input.shipId, job.status.error);
          }
        } finally {
          if (jobs.get(input.shipId) === job && !job.status.error) jobs.delete(input.shipId);
          changed(input.shipId);
        }
      },
    };
  }
  const activeDoctrineLabel = card => {
    const active = card.doctrines?.find(row => row.active);
    return active?.description || active?.id;
  };
  const policyRows = (card, { showActiveDoctrine = true } = {}) => [
    ...(card.doctrines || []).filter(row => showActiveDoctrine || !row.active).map(row =>
      [row.active ? "Active doctrine" : "Installed doctrine", row.description || row.id]),
    ["Triggers", card.triggers], ["Actions", card.actions],
    ["Authority", card.authority], ["Reset", card.reset]];
  function watchReviewCard(review) {
    if (review?.status === "reviewing") return { status: review.status, text: "Post-watch review running…" };
    if (review?.status !== "proposal" || !review.program || !review.policyCard) return null;
    return { status: review.status, text: review.rationale || review.summary, program: review.program,
      rows: [["Policy", review.policyCard.summary], ...policyRows(review.policyCard)] };
  }
  const interventionRows = row => [
    ["Trigger", row.trigger?.ruleId || row.trigger?.event], ["Action", row.action], ["Replaced", row.replacedOrder],
    ["Flight owner", row.flightOwner], ["Resume", row.resumeStatus?.replaceAll("-", " ")], ["Count", row.count],
  ].filter(([, value]) => value !== undefined && value !== null && value !== "");
  return { blocker, compilation, activeDoctrineLabel, policyRows, interventionRows, watchReviewCard };
});
