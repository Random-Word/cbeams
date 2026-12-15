"use strict";

// The review owns only the comparison and its temporary map framing. Staging
// hands ordinary per-hull sequences back to the planning editor in one edit.
window.CbeamsSiteCourses = function ({ subjects, currentKey, stage, frame, draw, gatewayName, qualifiedSite, durationText }) {
  const UI = window.TacticalUI, Play = window.CbeamsPlayState, Commands = window.CbeamsPlayCommands;
  const $ = id => document.getElementById(id);
  const panel = $("siteCourse"), options = $("courseOptions"), ships = $("courseShips");
  const status = $("courseStatus"), commit = $("courseStage");
  let review;

  function action(body, anchor) {
    const { eligible, excluded } = subjects();
    return { id: "plot-route", label: "Plot route here", glyph: "translate", key: "P",
      disabled: !eligible.length,
      summary: [`Compare public gateways · ${eligible.length} eligible`, ...excluded].join("\n"),
      hint: eligible.length ? "Compare estimated arrivals before replacing any flights." : excluded.join("\n"),
      run: () => open(body, anchor) };
  }

  // publicRoutes ranks individual chains. Compare like exits across the
  // selection without assuming identical entry gates, speeds or arrival clocks.
  function compare(members) {
    const byExit = new Map(), fromOne = members.every(m => m.ship.layer === 1);
    for (const { ship, routes } of members) for (const route of routes) {
      const viaTwo = fromOne && route.steps.some(step => step.toLayer === 2);
      const key = `${route.exitNodeId}:${viaTwo}`;
      const option = byExit.get(key) || { rows: [], viaTwo };
      if (option.rows.at(-1)?.ship === ship) continue;
      option.rows.push({ ship, route });
      byExit.set(key, option);
    }
    const result = [];
    for (const option of byExit.values()) {
      if (option.rows.length !== members.length) continue;
      const times = option.rows.map(row => row.route.transitSeconds);
      const gates = option.rows.map(row => row.route.steps.length);
      const lo = Math.min(...gates), hi = Math.max(...gates), last = Math.max(...times);
      result.push({ ...option, last, spread: last - Math.min(...times), gates: lo === hi ? lo : `${lo}–${hi}` });
    }
    return result.sort((a, b) => a.last - b.last || a.spread - b.spread);
  }

  const gateName = step => gatewayName({ id: step.nodeId, layer: step.fromLayer, toLayer: step.toLayer }, true);
  const eta = seconds => `+${Math.floor(Math.round(seconds) / 60)}m ${String(Math.round(seconds) % 60).padStart(2, "0")}s`;
  function position({ x, y }) {
    const { width, height } = panel.getBoundingClientRect();
    const p = UI.placeOverlay({ x, y, height, width, nearAnchor: true, obstacles: UI.hudObstacles([panel]),
      protectedRects: [{ left: x - 32, top: y - 32, right: x + 96, bottom: y + 32 }] });
    panel.style.left = `${p.left}px`; panel.style.top = `${p.top}px`;
  }
  async function open(body, anchor) {
    const { eligible, excluded, observation } = subjects(), key = currentKey();
    if (!eligible.length || !key) return;
    const session = { key, body, observation, members: [], capture: null };
    review = session;
    $("courseTitle").textContent = `Route to ${body.name} · L0`;
    $("courseChoices").hidden = true;
    $("courseExcluded").textContent = "";
    commit.textContent = "Stage flights";
    delete $("courseBasis").dataset.tip;
    status.textContent = "Comparing public gateways…";
    UI.controlAvailability(commit, [status.textContent]);
    panel.showModal();
    position(anchor);
    try {
      const view = Play.commander(observation);
      for (const [i, ship] of eligible.entries()) {
        // Keep cancel responsive during large fleet comparisons.
        if (eligible.length > 1) status.textContent = `Comparing public gateways · ${i + 1} of ${eligible.length}`;
        await new Promise(requestAnimationFrame);
        if (review !== session || !isCurrent()) return;
        const report = Play.publicRoutes(view, ship, body.id);
        const routes = report.routes.filter(r => r.steps.length && Number.isFinite(r.transitSeconds));
        if (!routes.length) excluded.push(`${ship.name}: ${report.reason || "no estimated gateway route"}`);
        else session.members.push({ ship, routes });
        $("courseBasis").dataset.tip = `${report.assumptions}\nCommon exits ranked by last arrival. Spread is last minus first. L0 leg is the distance after the last gate. Capture assumes an uncontested relic is present.`;
      }
      session.choices = compare(session.members);
      $("courseExcluded").textContent = excluded.length ? `Excluded (${excluded.length}) · ${excluded.join("\n")}` : "";
      if (!session.choices.length) {
        status.textContent = "No shared exit found. Select fewer hulls or plot individual transits.";
        UI.controlAvailability(commit, [status.textContent]); position(anchor); return;
      }
      renderChoices(session);
      select(0, anchor);
      options.querySelector("input").focus({ preventScroll: true });
    } catch (error) {
      status.textContent = error.message;
      UI.controlAvailability(commit, [error.message]);
    }
  }
  function renderChoices({ choices, members, body }) {
    $("courseExits").textContent = `L0 exit (${choices.length})`;
    $("courseETA").textContent = members.length === 1 ? "Est. arrival" : "Est. last";
    $("courseMetric").textContent = members.length === 1 ? "L0 leg (km)" : "Spread";
    options.innerHTML = choices.map(({ rows, viaTwo, last, spread, gates }, i) =>
      `<label class="course-columns"><span><input type="radio" name="site-exit" value="${i}" ${i ? "" : "checked"}>` +
      `${UI.escape(gateName(rows[0].route.steps.at(-1)))}${viaTwo ? " via L2" : ""}</span>` +
      `<b>${gates}</b><b>${eta(last)}</b><b>${members.length > 1 ? durationText(spread) : Math.round(rows[0].route.finalDistance).toLocaleString()}</b></label>`).join("");
    ships.innerHTML = members.map(({ ship }, i) => `<div><strong>${UI.escape(ship.name)}</strong><output></output>` +
      `<button type="button" data-crew="${i}" aria-pressed="false">Approach + capture</button><small></small></div>`).join("");
    members.forEach(({ ship }, i) => {
      const button = ships.children[i].querySelector("button");
      button.setAttribute("aria-label", `Approach + capture with ${ship.name}`);
      button.dataset.tip = "Assign one extractor. The other hulls orbit. Press again for orbit only.";
      UI.controlAvailability(button, [
        !ship.modules.capture && "No operational capture module.",
        ship.modules.capture && ship.cargoCount >= ship.cargoCapacity && "No empty capture slot.",
        !qualifiedSite(body.id, [ship]) && "No qualified site evidence. Choose a public starting site or survey this body first.",
      ].filter(Boolean));
    });
    $("courseChoices").hidden = false;
    options.scrollTop = ships.scrollTop = 0;
  }
  function updateGoal() {
    const { capture, members } = review;
    members.forEach(({ ship }, i) => {
      const row = ships.children[i], active = capture === ship.id;
      const button = row.querySelector("button");
      button.setAttribute("aria-pressed", String(active));
      row.querySelector("strong").textContent = `${ship.name} · ${active ? "Capture" : "Orbit"}`;
    });
    commit.textContent = `Stage ${members.length === 1 ? capture ? "approach + capture" : "orbit" : `${members.length} flights`}`;
    const extractor = members.find(m => m.ship.id === capture)?.ship;
    status.textContent = `${members.length === 1 ? "Replaces flight" : `Replaces ${members.length} flights`} · ` +
      (extractor ? `${extractor.name} · uncontested capture assumed` : "orbit only");
    UI.controlAvailability(commit, []);
  }
  function select(index, anchor) {
    const { choices, observation, body } = review;
    review.choice = choices[index];
    const { rows } = review.choice;
    const paths = rows.map(({ ship, route }, i) => {
      const row = ships.children[i];
      row.querySelector("output").textContent = eta(route.transitSeconds);
      row.querySelector("small").textContent = route.steps.map(s => `L${s.fromLayer} ${gateName(s)}`).join(" → ") + " → L0";
      return [ship, ...route.steps.map(s => observation.gateways.find(g => g.id === s.nodeId && g.layer === s.fromLayer)), body];
    });
    review.paths = paths;
    updateGoal();
    if (anchor) position(anchor);
    frame(paths);
    draw();
  }
  function paint(ctx, t, label) {
    if (!review?.paths) return;
    const nodes = new Set();
    ctx.save();
    for (const path of review.paths) {
      let prior;
      for (const p of path) {
        const q = t.point(p);
        if (prior) {
          ctx.setLineDash([3, 5]); ctx.strokeStyle = p === review.body ? "#00e5ff" : "#00e5ffa6"; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(prior.x, prior.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
        prior = q;
        if (nodes.has(p)) continue;
        nodes.add(p);
        ctx.setLineDash([]);
        if (p === review.body) label(q, `${p.name} · L0 estimate`, "#ffbd38", 24, true);
        else if (p.toLayer != null) {
          UI.mapGlyph(ctx, p, q);
          label(q, `L${p.layer} → L${p.toLayer} · ${gatewayName(p, true)}`, "#ffbd38", 23, true);
        } else {
          ctx.beginPath(); ctx.arc(q.x, q.y, 5, 0, Math.PI * 2); ctx.strokeStyle = "#348aff"; ctx.stroke();
          label(q, `${p.name} · L${p.layer}`, "#8cc6d7", 22, true);
        }
      }
    }
    ctx.restore();
  }
  function isCurrent() {
    if (!review || !panel.open) return false;
    if (review.key === currentKey()) return true;
    close(false); return false;
  }
  function close(redraw = true) {
    review = null; panel.close();
    frame(null);
    if (redraw) draw();
  }
  commit.onclick = () => {
    if (!isCurrent() || !review.choice || commit.getAttribute("aria-disabled") === "true") return;
    const { eligible, observation } = subjects(), { choice, capture, body } = review;
    try {
      const flights = new Map();
      for (const { ship, route } of choice.rows) {
        const current = eligible.find(s => s.id === ship.id);
        if (!current || capture === ship.id && (!current.modules.capture || current.cargoCount >= current.cargoCapacity ||
          !qualifiedSite(body.id, [current])))
          throw new Error(`${ship.name}: orders changed. Cancel and compare again.`);
        const preset = { bodyId: body.id, capture: capture === ship.id, gateways: route.steps.map(step => step.nodeId) };
        const { bodies, rules, gateways } = observation;
        flights.set(ship.id, Commands.captureApproach(preset, { bodies, rules, gateways, shipId: ship.id, own: [current] }));
      }
      stage(flights, body, () => close(false));
    } catch (error) {
      status.textContent = error.message;
    }
  };
  options.onchange = e => select(Number(e.target.value));
  ships.onclick = e => {
    const button = e.target.closest("button");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    const id = review.members[button.dataset.crew].ship.id;
    review.capture = review.capture === id ? null : id;
    updateGoal();
  };
  UI.instrumentButton($("courseClose"), "close", "Cancel route preview (Escape)");
  $("courseClose").onclick = $("courseCancel").onclick = () => close();
  panel.oncancel = e => { e.preventDefault(); close(); };
  panel.onclick = e => {
    if (e.target !== panel) return;
    const r = panel.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  };
  return { action, isCurrent, paint };
};
