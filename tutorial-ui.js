(function () {
  "use strict";
  const { PRESET_ID, VERSION, MILESTONES, COMPLETE, evaluateMilestones } = window.TutorialScenario;
  const marks = {
    pending: '<circle cx="6" cy="6" r="3"/>',
    active: '<path d="M6 1.5 10.5 6 6 10.5 1.5 6Z"/>',
    provisional: '<path d="M2 6.5 5 9.5 10.5 3" stroke-dasharray="2 1"/>',
    complete: '<path d="M2 6.5 5 9.5 10.5 3"/>',
    skipped: '<path d="M2.5 8.5 9.5 3.5"/>',
  };
  const mark = shape => `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.25" aria-hidden="true">${marks[shape]}</svg>`;
  function attach({ launch, show, ask, coach, canvas }) {
    const card = document.getElementById("tutorialCard"), dock = document.getElementById("adjutantDock");
    card.innerHTML = `
      <div id="tutorialConditions" class="tutorial-conditions" hidden>
        <ul aria-label="Milestone conditions"></ul>
        <button type="button" class="tutorial-recover" title="No surviving hull has a capture rig."
          aria-description="No surviving hull has a capture rig." hidden>Restart drill</button>
      </div>
      <div class="tutorial-header">
        <button type="button" class="tutorial-title" aria-expanded="false" aria-controls="tutorialConditions"></button>
        <ol class="tutorial-pips" aria-label="Lesson progress">${MILESTONES.map(() => "<li></li>").join("")}</ol>
        <button type="button" class="tutorial-ask" aria-label="Ask Adjutant about this lesson" title="Ask Adjutant about this lesson">?</button>
        <button type="button" class="tutorial-show">Show me</button>
        <button type="button" class="tutorial-overflow" aria-label="Tutorial options" aria-expanded="false" aria-controls="tutorialOptions">
          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="13" cy="8" r="1"/></svg>
        </button>
      </div>
      <div id="tutorialOptions" class="tutorial-options" hidden>
        <button type="button" class="tutorial-skip">Skip step</button>
        <button type="button" class="tutorial-quiet" aria-pressed="false">Quiet coaching</button>
        <button type="button" class="tutorial-restart">Restart drill</button>
      </div>`;
    const find = name => card.querySelector(`.tutorial-${name}`);
    const title = find("title"), details = find("conditions"), options = find("options"), overflow = find("overflow");
    const pips = [...find("pips").children], list = details.querySelector("ul");
    let key = "", progress, step, view, context, played = [], quiet = false, savedText = "";
    const logged = new Set();
    let pinned = false, hovering = false, focus = false, dragging = false, chipKey;
    function save() {
      const text = JSON.stringify({ ...progress, played, quiet });
      if (text === savedText) return;
      savedText = text;
      try { sessionStorage.setItem(key, text); } catch {}
    }
    function layout() {
      if (card.hidden || dock.hidden) return;
      const ticker = document.getElementById("adjutantTicker");
      const dockTop = dock.getBoundingClientRect().top;
      const top = ticker?.classList.contains("active") && document.getElementById("adjutantPanel").hidden ?
        Math.min(dockTop, ticker.getBoundingClientRect().top) : dockTop;
      card.style.bottom = `${innerHeight - top + 6}px`;
      document.body.style.setProperty("--tutorial-rail-reserve", `${card.offsetHeight + 8}px`);
    }
    function disclose() {
      details.hidden = (!step && progress?.blockerCode !== "NO_CAPTURE_HULL") ||
        dragging || !(pinned || hovering || focus || progress?.blockerCode === "NO_CAPTURE_HULL");
      title.setAttribute("aria-expanded", String(!details.hidden));
      layout();
    }
    function menu(open) {
      options.hidden = !open; overflow.setAttribute("aria-expanded", String(open));
    }
    function update(nextView, uiContext) {
      view = nextView; context = uiContext;
      if (view?.preset !== PRESET_ID || view.side !== "a") {
        card.hidden = true; key = ""; progress = null;
        document.body.style.removeProperty("--tutorial-rail-reserve");
        return;
      }
      const nextKey = `cbeams-tutorial:${VERSION}:${view.matchId}`;
      if (nextKey !== key) {
        key = nextKey; progress = null; played = []; quiet = false; savedText = ""; pinned = false; logged.clear(); menu(false);
        try {
          const previous = JSON.parse(sessionStorage.getItem(key));
          if (previous) { progress = previous; played = previous.played ?? []; quiet = previous.quiet === true; }
        } catch {}
      }
      progress = evaluateMilestones({ view, uiContext, priorState: progress ?? {} });
      card.hidden = false;
      const index = MILESTONES.findIndex(row => row.id === progress.activeStepId);
      step = MILESTONES[index];
      const extracted = progress.observedIds.includes("survey-extract");
      const label = extracted ? "Qualification complete" : step ? `${index + 1}/6 · ${step.title}` : "Ember Watch · Review";
      if (title.textContent !== label) title.textContent = label;
      title.toggleAttribute("data-complete", extracted);
      for (const [i, row] of MILESTONES.entries()) {
        const status = progress.observedIds.includes(row.id) ? "complete" :
          progress.skippedIds.includes(row.id) ? "skipped" : progress.provisionalIds.includes(row.id) ? "provisional" :
            index === i ? "active" : "pending";
        const pip = pips[i];
        if (pip.dataset.status === status) continue;
        pip.dataset.status = status; pip.innerHTML = mark(status);
        pip.title = `${row.title} · ${status}`; pip.setAttribute("aria-label", pip.title);
      }
      const conditions = step ? progress.conditions[step.id] : [];
      const stamp = JSON.stringify(conditions);
      if (stamp !== chipKey) {
        chipKey = stamp;
        list.replaceChildren(...conditions.map(({ label: text, met }) => {
          const chip = document.createElement("li"); chip.dataset.met = String(met);
          chip.innerHTML = met ? mark("complete") : '<svg viewBox="0 0 12 12" stroke="currentColor" aria-hidden="true"><path d="m3 3 6 6m0-6-6 6"/></svg>';
          chip.append(text); chip.setAttribute("aria-label", `${text}: ${met ? "met" : "pending"}`);
          return chip;
        }));
      }
      find("recover").hidden = progress.blockerCode !== "NO_CAPTURE_HULL";
      find("skip").disabled = !step || extracted;
      find("quiet").setAttribute("aria-pressed", String(quiet));
      find("show").textContent = extracted ? "Replay" : "Show me";
      find("show").disabled = !step && !extracted;
      find("ask").disabled = !step || extracted;
      disclose();
      const clip = extracted ? COMPLETE : step;
      if (!quiet && clip && !logged.has(clip.clipId) && coach(clip, !played.includes(clip.clipId))) {
        logged.add(clip.clipId);
        if (!played.includes(clip.clipId)) played.push(clip.clipId);
      }
      save();
    }
    title.onclick = () => { pinned = !pinned; disclose(); };
    overflow.onclick = () => menu(options.hidden);
    find("skip").onclick = () => {
      if (!step) return;
      progress.skippedIds.push(step.id); menu(false); update(view, context); title.focus();
    };
    find("quiet").onclick = () => { quiet = !quiet; update(view, context); };
    find("show").onclick = () => show(progress.observedIds.includes("survey-extract") ? null : step);
    find("ask").onclick = () => {
      if (step) ask(`Coach me through Ember Watch: ${step.title}. Explain the next action from my current plot, and ping its control without staging or sealing.`);
    };
    const restart = () => { menu(false); launch(); };
    find("restart").onclick = find("recover").onclick = restart;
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
    const resize = new ResizeObserver(layout);
    resize.observe(dock);
    resize.observe(card);
    const ticker = document.getElementById("adjutantTicker");
    if (ticker) new MutationObserver(layout).observe(ticker, { attributeFilter: ["class"], childList: true });
    window.addEventListener("resize", layout);
    function inputContext() {
      if (!progress) return undefined;
      const { activeStepId, observedIds, skippedIds, blockerCode, evidenceRef } = progress;
      return { version: VERSION, presetId: PRESET_ID, activeStepId, observedIds, skippedIds, blockerCode, evidenceRef,
        coaching: quiet ? "quiet" : "guided" };
    }
    return { update, inputContext };
  }
  window.CbeamsTutorialUI = { attach };
})();
