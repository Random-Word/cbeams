(function () {
  "use strict";
  const { VERSION, MISSILE_DEFENSE_ID, MISSILE_ATTACK_ID, getSimulation, nextSimulation, isTutorialPreset,
    evaluateMilestones } = window.TutorialScenario;
  const missileDebriefs = new Set(["warheads-engaged", "salvo-defeated", "target-struck"]);
  const recoveryNotes = {
    NO_CAPTURE_HULL: "No surviving hull has a capture rig.",
    DRILL_HULL_LOST: "No hulls survived to finish the simulation.",
    DRILL_DRIVES_LOST: "No surviving hull has operational drives for the burn.",
    DRILL_MODULES_LOST: "At least two working modules are needed to form and dock two hulls.",
  };
  const completionKey = "cbeams-tutorial-completed";
  function completedSimulations() {
    try {
      const saved = JSON.parse(localStorage.getItem(completionKey));
      if (Array.isArray(saved)) return new Set(saved.filter(isTutorialPreset));
    } catch {}
    return new Set();
  }
  function recordCompletion(id) {
    const completed = completedSimulations();
    if (completed.has(id)) return;
    completed.add(id);
    try { localStorage.setItem(completionKey, JSON.stringify([...completed])); } catch {}
  }
  const marks = {
    pending: '<circle cx="6" cy="6" r="3"/>',
    active: '<path d="M6 1.5 10.5 6 6 10.5 1.5 6Z"/>',
    provisional: '<path d="M2 6.5 5 9.5 10.5 3" stroke-dasharray="2 1"/>',
    complete: '<path d="M2 6.5 5 9.5 10.5 3"/>',
    skipped: '<path d="M2.5 8.5 9.5 3.5"/>',
  };
  const mark = shape => `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.25" aria-hidden="true">${marks[shape]}</svg>`;
  function substepFor(step, conditions) {
    switch (step.id) {
      case "fit-deploy": return !conditions[0].met ? "fit-capture" : "deploy";
      case "chart-transit": return !conditions[0].met ? "plot-transit" : "observe-transit";
      case "brief-seal": return !conditions[0].met || !conditions[1].met ? "brief-captains" : "seal";
      case "survey-extract": return !conditions[1].met ? "capture-relic" : "extract-relic";
      default: return step.id;
    }
  }
  function attach({ launch, openPicker, mainMenu, canShowCompletion, show, clearPings, ask, coach, canvas }) {
    const card = document.getElementById("tutorialCard");
    const dialog = document.getElementById("tutorialCompleteDialog");
    const nextButton = document.getElementById("tutorialCompleteNext");
    const keepButton = document.getElementById("tutorialCompleteKeep");
    const retryButton = document.getElementById("tutorialCompleteReplay");
    card.innerHTML = `
      <div id="tutorialConditions" class="tutorial-conditions" hidden>
        <ul aria-label="Milestone conditions"></ul>
        <p class="tutorial-note" hidden></p>
        <button type="button" class="tutorial-recover" hidden>Restart simulation</button>
      </div>
      <div class="tutorial-header">
        <button type="button" class="tutorial-title" aria-expanded="false" aria-controls="tutorialConditions"></button>
        <ol class="tutorial-pips" aria-label="Lesson progress"></ol>
        <button type="button" class="tutorial-ask" aria-label="Ask Adjutant about this lesson" data-tip="Ask Adjutant about this lesson"><svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4m5-7v10m5-12v14m5-10v6"/></svg></button>
        <button type="button" class="tutorial-show">Show me</button>
        <button type="button" class="tutorial-overflow" aria-label="Tutorial options" aria-expanded="false" aria-controls="tutorialOptions">
          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="13" cy="8" r="1"/></svg>
        </button>
      </div>
      <div class="tutorial-completion" role="group" aria-label="Simulation actions" hidden>
        <button type="button" class="tutorial-next">Next simulation</button>
        <button type="button" class="tutorial-restart-complete">Restart simulation</button>
        <button type="button" class="tutorial-all">All simulations</button>
      </div>
      <div id="tutorialOptions" class="tutorial-options" hidden>
        <button type="button" class="tutorial-skip">Skip step</button>
        <button type="button" class="tutorial-quiet" aria-pressed="false">Quiet coaching</button>
        <button type="button" class="tutorial-restart">Restart simulation</button>
      </div>`;
    const find = name => card.querySelector(`.tutorial-${name}`);
    const title = find("title"), details = find("conditions"), options = find("options"), overflow = find("overflow");
    const pipList = find("pips"), list = details.querySelector("ul"), note = find("note");
    let key = "", progress, step, view, context, simulation, complete, replay, played = [], quiet = false, savedText = "";
    let substep, cueKey = "", cueFrame, completionHandled, completionMode, completionStatus, completionScheduled = false;
    const logged = new Set();
    let pinned = false, hovering = false, focus = false, dragging = false, chipKey;
    function save() {
      const text = JSON.stringify({ ...progress, played, quiet });
      if (text === savedText) return;
      savedText = text;
      try { sessionStorage.setItem(key, text); } catch {}
    }
    function disclose() {
      const summary = complete && Object.keys(progress?.evidenceLabels || {}).length > 0;
      const recovery = recoveryNotes[progress?.blockerCode];
      details.hidden = dragging || !(summary || recovery || (step && (pinned || hovering || focus)));
      title.setAttribute("aria-expanded", String(!details.hidden));
    }
    function menu(open) {
      options.hidden = !open; overflow.setAttribute("aria-expanded", String(open));
    }
    function updateCue(nextKey) {
      if (nextKey === cueKey) return;
      cancelAnimationFrame(cueFrame);
      if (cueKey) clearPings();
      cueKey = nextKey;
      if (cueKey && !quiet) cueFrame = requestAnimationFrame(() => show(step, { substep, auto: true }));
    }
    function coachOnce(clip) {
      if (quiet || !clip || logged.has(clip.clipId) || !coach(clip, !played.includes(clip.clipId))) return;
      logged.add(clip.clipId);
      if (!played.includes(clip.clipId)) played.push(clip.clipId);
    }
    const playbackReview = () => complete && view.turnReport &&
      simulation.milestones.find(row => ["captain-reacted", "orders-executed", "salvo-defeated", "target-struck"].includes(row.id));
    function update(nextView, uiContext) {
      view = nextView; context = uiContext;
      simulation = getSimulation(view?.preset);
      if (!simulation || view.side !== "a") {
        card.hidden = true; key = ""; progress = null;
        if (dialog.open) dialog.close();
        updateCue("");
        return;
      }
      const nextKey = `cbeams-tutorial:${VERSION}:${view.matchId}`;
      if (nextKey !== key) {
        updateCue("");
        if (dialog.open) dialog.close();
        key = nextKey; progress = null; complete = false; played = []; quiet = false; savedText = ""; pinned = false; logged.clear(); menu(false);
        completionHandled = false; completionMode = null;
        pipList.replaceChildren(...simulation.milestones.map(() => document.createElement("li")));
        try {
          const previous = JSON.parse(sessionStorage.getItem(key));
          if (previous) { progress = previous; played = previous.played ?? []; quiet = previous.quiet === true; }
        } catch {}
      }
      progress = evaluateMilestones({ view, uiContext, priorState: progress ?? {} });
      card.hidden = false;
      const { milestones, predeployed } = simulation;
      const index = milestones.findIndex(row => row.id === progress.activeStepId);
      step = milestones[index];
      const { reason, winner } = view.outcome ?? {};
      const destroyed = reason === "drill-fleet-destroyed";
      const weaponOutcome = ["drill-threat-neutralized", "drill-weapons-lost", "drill-stalemate"].includes(reason);
      const scenarioFailure = ["drill-courier-damaged", "drill-time-limit", "drill-bastion-lost", "drill-strike-spent"].includes(reason);
      const failure = predeployed && (scenarioFailure ||
        (destroyed || weaponOutcome) && winner !== view.side);
      const victory = predeployed && (destroyed || weaponOutcome || reason === "drill-salvo-defeated") && winner === view.side;
      const observedAll = milestones.every(row => progress.observedIds.includes(row.id));
      if (observedAll && !complete && !failure) recordCompletion(simulation.id);
      complete = observedAll && !failure;
      const missed = victory && !observedAll;
      const mode = failure ? "failure" : missed ? "missed" : victory ? "victory" : complete ? "complete" : null;
      if (completionMode !== mode) {
        completionMode = mode;
        completionHandled = false;
        try { completionHandled = sessionStorage.getItem(dismissalKey()) === "1"; } catch {}
      }
      completionStatus = weaponOutcome || ["drill-salvo-defeated", "drill-bastion-lost", "drill-strike-spent"].includes(reason) ? view.outcome.message :
        victory ? "Opposing force destroyed." : destroyed ? "Your fleet was destroyed." :
        reason === "drill-courier-damaged" ? "Courier took damage. Cross the rally line intact." :
        failure ? "The simulation time limit was reached." : "Simulation complete";
      if (missed) completionStatus += ` Missed: ${milestones.filter(row => !progress.observedIds.includes(row.id))
        .map(row => row.title).join(", ")}.`;
      replay = !predeployed && progress.observedIds.includes("survey-extract");
      const label = predeployed ?
        `${simulation.title} · ${failure ? "Failed" : missed ? "Objectives missed" : victory ? "Victory" : complete ? "Complete" : step ? `${index + 1}/${milestones.length}` : "Review"}` :
        replay ? "Qualification complete" : step ? `${index + 1}/${milestones.length} · ${step.title}` : "Ember Watch · Review";
      if (title.textContent !== label) title.textContent = label;
      title.toggleAttribute("data-complete", complete || replay);
      const notes = predeployed && step ? [step.title, ...step.conceptNotes].join("\n") : "";
      if (title.dataset.tip !== notes) {
        if (notes) title.dataset.tip = notes;
        else delete title.dataset.tip;
      }
      const recovery = recoveryNotes[progress.blockerCode];
      const cardNote = recovery && predeployed ? recovery : step?.cardNote || "";
      note.hidden = !cardNote;
      if (note.textContent !== cardNote) note.textContent = cardNote;
      for (const [i, row] of milestones.entries()) {
        const status = progress.observedIds.includes(row.id) ? "complete" :
          progress.skippedIds.includes(row.id) ? "skipped" : progress.provisionalIds.includes(row.id) ? "provisional" :
            index === i ? "active" : "pending";
        const pip = pipList.children[i];
        if (pip.dataset.status === status) continue;
        pip.dataset.status = status; pip.innerHTML = mark(status);
        pip.title = `${row.title} · ${status}`; pip.setAttribute("aria-label", pip.title);
      }
      const conditions = step ? progress.conditions[step.id] : [];
      const chips = [...Object.values(progress.evidenceLabels || {}).map(label => ({ label, met: true })), ...conditions];
      const stamp = JSON.stringify(chips);
      if (stamp !== chipKey) {
        chipKey = stamp;
        list.replaceChildren(...chips.map(({ label: text, met }) => {
          const chip = document.createElement("li"); chip.dataset.met = String(met);
          chip.innerHTML = met ? mark("complete") : '<svg viewBox="0 0 12 12" stroke="currentColor" aria-hidden="true"><path d="m3 3 6 6m0-6-6 6"/></svg>';
          chip.append(text); chip.setAttribute("aria-label", `${text}: ${met ? "met" : "pending"}`);
          return chip;
        }));
      }
      const recover = find("recover");
      recover.hidden = !recovery;
      if (recovery) {
        recover.title = recovery;
        recover.setAttribute("aria-description", recovery);
      }
      find("skip").disabled = !step || replay;
      find("quiet").setAttribute("aria-pressed", String(quiet));
      find("show").textContent = replay ? "Replay" : "Show me";
      find("show").hidden = predeployed && complete;
      find("show").disabled = (!step || view.phase === "complete" || !!recovery && predeployed) && !replay;
      find("ask").hidden = complete;
      find("ask").disabled = !step || replay;
      find("completion").hidden = !complete;
      find("restart").hidden = complete;
      find("next").hidden = !nextSimulation(simulation.id);
      disclose();
      substep = step ? substepFor(step, conditions) : undefined;
      updateCue(step && !find("show").disabled && !replay ? `${step.id}:${substep}:${uiContext.cues?.[substep] ?? ""}` : "");
      if (["drill-captains-v1", "drill-captains-ai-v1"].includes(simulation.id))
        for (const milestone of milestones) if (progress.observedIds.includes(milestone.id)) coachOnce(milestone);
      if ([MISSILE_DEFENSE_ID, MISSILE_ATTACK_ID].includes(simulation.id))
        for (const milestone of milestones)
          if (missileDebriefs.has(milestone.id) && progress.observedIds.includes(milestone.id)) coachOnce(milestone);
      if (!missileDebriefs.has(step?.id)) coachOnce(complete || replay ? simulation.complete : step);
      save();
      scheduleCompletion();
    }
    const dismissalKey = () => `${key}:completion:${simulation.id}${completionMode === "complete" ? "" : `:${completionMode}`}`;
    function dismissCompletion() {
      completionHandled = true;
      try { sessionStorage.setItem(dismissalKey(), "1"); } catch {}
      if (dialog.open) dialog.close();
    }
    function scheduleCompletion() {
      if (!key || !completionMode || completionHandled || completionScheduled || dialog.open || !canShowCompletion()) return;
      completionScheduled = true;
      queueMicrotask(() => {
        completionScheduled = false;
        if (!key || !completionMode || completionHandled || !canShowCompletion() || document.querySelector("dialog[open]")) return;
        const failed = completionMode === "failure" || completionMode === "missed";
        const next = !failed && nextSimulation(simulation.id);
        dialog.dataset.outcome = completionMode;
        document.getElementById("tutorialCompleteTitle").textContent = completionMode === "missed" ? "Victory · Objectives missed" : failed ? "Simulation failed" :
          completionMode === "victory" ? "Simulation victory" : simulation.complete.title ?? simulation.title;
        document.getElementById("tutorialCompleteStatus").textContent = completionStatus;
        nextButton.hidden = !next;
        nextButton.textContent = next ? `Next: ${next.title}` : "";
        retryButton.textContent = failed ? "Retry simulation" : "Replay simulation";
        retryButton.classList.toggle("primary", failed);
        retryButton.classList.toggle("dialog-primary", failed);
        retryButton.classList.toggle("dialog-ghost", !failed);
        keepButton.textContent = playbackReview() ? "Review turn playback" : view.phase === "complete" ? "Review plot" : "Keep playing";
        dialog.showModal();
        (failed ? retryButton : next ? nextButton : keepButton).focus({ preventScroll: true });
      });
    }
    document.addEventListener("close", scheduleCompletion, true);
    dialog.addEventListener("cancel", event => { event.preventDefault(); dismissCompletion(); });
    keepButton.onclick = () => {
      dismissCompletion();
      const review = playbackReview();
      if (review) show(review);
    };
    nextButton.onclick = () => proceed(nextSimulation(simulation.id)?.id);
    retryButton.onclick = () => proceed(simulation.id);
    document.getElementById("tutorialCompleteMenu").onclick = () => { dismissCompletion(); mainMenu(); };
    title.onclick = () => { pinned = !pinned; disclose(); };
    overflow.onclick = () => menu(options.hidden);
    find("skip").onclick = () => {
      if (!step) return;
      progress.skippedIds.push(step.id); menu(false); update(view, context); title.focus();
    };
    find("quiet").onclick = () => { quiet = !quiet; updateCue(""); update(view, context); };
    find("show").onclick = () => {
      cancelAnimationFrame(cueFrame);
      show(replay ? null : step, { substep, auto: false });
    };
    find("ask").onclick = () => {
      if (find("ask").getAttribute("aria-disabled") === "true") return;
      if (step) ask(`Coach me through ${simulation.title}: ${step.title}. Explain the next action from my current plot, and ping its control without staging or ending the turn.`);
    };
    function proceed(id) {
      if (!id) return;
      if (completionMode) dismissCompletion();
      menu(false); cancelAnimationFrame(cueFrame); clearPings(); launch(id);
    }
    const restart = () => proceed(simulation.id);
    find("restart").onclick = find("recover").onclick = find("restart-complete").onclick = restart;
    find("next").onclick = () => proceed(nextSimulation(simulation.id)?.id);
    find("all").onclick = openPicker;
    card.addEventListener("pointerenter", () => { hovering = true; disclose(); });
    card.addEventListener("pointerleave", () => { hovering = false; disclose(); });
    card.addEventListener("focusin", event => { focus = event.target === title; disclose(); });
    card.addEventListener("focusout", event => {
      if (!card.contains(event.relatedTarget)) { focus = false; menu(false); disclose(); }
    });
    card.addEventListener("keydown", event => {
      if (event.key === "Escape") { menu(false); pinned = hovering = focus = false; disclose(); overflow.focus(); event.stopPropagation(); }
    });
    document.addEventListener("pointerdown", event => {
      if (!card.contains(event.target) && !options.hidden) menu(false);
      if (event.target === canvas && !card.hidden) { dragging = true; disclose(); }
    }, true);
    for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, () => {
      if (dragging) { dragging = false; disclose(); }
    }, true);
    function inputContext() {
      if (!progress) return undefined;
      const { activeStepId, observedIds, skippedIds, blockerCode, evidenceRef } = progress;
      return { version: VERSION, presetId: simulation.id, activeStepId, observedIds, skippedIds, blockerCode, evidenceRef,
        coaching: quiet ? "quiet" : "guided" };
    }
    const regroupDetachedIds = matchId => view?.matchId === matchId ? Object.keys(progress?.separatedFrom ?? {}) : [];
    return { update, inputContext, scheduleCompletion, regroupDetachedIds };
  }
  window.CbeamsTutorialUI = { attach, completedSimulations };
})();
