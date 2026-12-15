"use strict";

// The review owns only the comparison and its temporary map framing. Staging
// hands ordinary per-hull sequences back to the planning editor in one edit.
window.CbeamsSiteCourses = function ({ subjects, currentKey, stage, frame, draw, gatewayName, qualifiedSite, durationText, forecast, squadrons }) {
  const UI = window.TacticalUI, Play = window.CbeamsPlayState, Commands = window.CbeamsPlayCommands;
  const $ = id => document.getElementById(id);
  const panel = $("siteCourse"), options = $("courseOptions"), ships = $("courseShips");
  const status = $("courseStatus"), commit = $("courseStage");
  const expand = $("courseCoordinate"), scrub = $("courseScrub"), chart = $("courseMap");
  const Time = UI.timeProjection;
  let review;

  function action(body, anchor) {
    const { eligible, excluded } = subjects();
    return { id: "plot-route", label: "Plot route here", glyph: "translate", key: "P",
      disabled: !eligible.length,
      summary: [`Compare public gateways · ${eligible.length} eligible`, ...excluded].join("\n"),
      hint: eligible.length ? "Compare transit estimates and forecast orbit arrivals in Coordinate." : excluded.join("\n"),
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
    const session = { key, body, observation, members: [], capture: null, anchor };
    review = session;
    $("courseTitle").textContent = `Route to ${body.name} · L0`;
    $("courseChoices").hidden = true;
    expand.hidden = true;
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
        $("courseBasis").dataset.tip = `${report.assumptions}\nCommon exits ranked by last estimated transit. Coordinate previews the selected route for 3 hours. Gap measures first to last goal, without retiming flights. Capture assumes an uncontested relic is present and changes the first goal to capture readiness.`;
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
    $("courseETA").textContent = "Transit est.";
    $("courseMetric").textContent = members.length === 1 ? "L0 leg (km)" : "Spread";
    options.innerHTML = choices.map(({ rows, viaTwo, last, spread, gates }, i) =>
      `<label class="course-columns"><span><input type="radio" name="site-exit" value="${i}" ${i ? "" : "checked"}>` +
      `${UI.escape(gateName(rows[0].route.steps.at(-1)))}${viaTwo ? " via L2" : ""}</span>` +
      `<b>${gates}</b><b>${eta(last)}</b><b>${members.length > 1 ? durationText(spread) : Math.round(rows[0].route.finalDistance).toLocaleString()}</b><span class="course-result"></span></label>`).join("");
    const groups = new Map(), squads = [...squadrons().values()];
    for (const m of members) {
      const squad = squads.find(s => s.members.some(h => h.shipId === m.ship.id));
      if (!groups.has(squad)) groups.set(squad, groups.size);
      m.group = groups.get(squad);
    }
    review.names = members.map((_, i) => [...groups.keys()][i]?.name || `Group ${i + 1}`);
    ships.innerHTML = members.map(({ ship, group }, i) => `<div><strong>${UI.escape(ship.name)}</strong>` +
      `<select data-native aria-label="${UI.escape(ship.name)} review group">${review.names.map((name, j) =>
        `<option value="${j}"${j === group ? " selected" : ""}>${UI.escape(name)}</option>`).join("")}</select>` +
      `<span>${ship.acceleration.toFixed(3)}</span><output></output><span class="course-result"></span>` +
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
    expand.hidden = false;
    $("courseLimit").value = 60;
    $("courseLocal").textContent = `${body.name} frame`;
    setMode(false);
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
    review.replacement = `${members.length === 1 ? "Replaces flight" : `Replaces ${members.length} flights`} · ` +
      (extractor ? `${extractor.name} · uncontested capture assumed` : "orbit only");
    status.textContent = review.replacement;
    UI.controlAvailability(commit, []);
    if (review.expanded) runForecast();
  }
  function select(index, anchor) {
    const { choices, observation, body } = review;
    review.choice = choices[index];
    const { rows } = review.choice;
    const paths = rows.map(({ ship, route }, i) => {
      const row = ships.children[i];
      row.querySelector("output").textContent = eta(route.transitSeconds);
      row.querySelector("small").textContent = route.steps.map(s => `L${s.fromLayer} ${gateName(s)}`).join(" → ") + " → L0";
      row.querySelector("select").dataset.tip = `${row.querySelector("small").textContent}\nReview groups only. No change to squadrons or timing.`;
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
        if (p === review.body) label(q, `${p.name} · L0 estimate`, UI.bodyColor(p), 24, true);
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
    review?.controller?.abort();
    if (review?.expanded) setExpanded(false);
    review = null; panel.close();
    frame(null);
    if (redraw) draw();
  }
  function proposedFlights() {
    const { eligible, observation } = subjects(), { choice, capture, body } = review;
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
    return flights;
  }
  commit.onclick = () => {
    if (!isCurrent() || !review.choice || commit.getAttribute("aria-disabled") === "true") return;
    try {
      stage(proposedFlights(), review.body, () => close(false));
    } catch (error) {
      status.textContent = error.message;
    }
  };
  function setExpanded(on) {
    review.expanded = on;
    panel.classList.toggle("coordinating", on);
    expand.setAttribute("aria-expanded", String(on));
    expand.textContent = on ? "Quick routes" : "Coordinate";
    $("courseChart").hidden = $("courseHead").hidden = !on;
    $("courseWindows").hidden = !on || review.members.length === 1;
    $("courseTitle").textContent = `${on ? "Coordinate" : "Route to"} ${review.body.name} · L0`;
    if (on) {
      panel.style.left = panel.style.top = "";
      setFrame(false);
      runForecast();
    } else {
      review.controller?.abort();
      review.result = null;
      position(review.anchor);
    }
  }
  expand.onclick = () => { if (isCurrent()) setExpanded(!review.expanded); };
  function range(rows) {
    const times = rows.map(r => r.at);
    if (!times.every(Number.isFinite)) return null;
    const first = Math.min(...times), last = Math.max(...times);
    return { first, last, gap: last - first };
  }
  async function runForecast() {
    review.controller?.abort();
    const controller = review.controller = new AbortController(), { signal } = controller;
    const { choice, observation, members, capture } = review;
    review.result = null;
    const summary = options.children[review.choices.indexOf(choice)].querySelector(".course-result");
    summary.textContent = "";
    status.textContent = review.replacement;
    $("courseClock").textContent = "Forecasting selected exit…";
    $("coursePlace").textContent = $("courseGap").textContent = $("courseLanes").textContent = "";
    $("courseRetry").hidden = true;
    scrub.disabled = true;
    chart.getContext("2d").clearRect(0, 0, chart.width, chart.height);
    for (const id of ["courseNow", "courseLast"]) UI.controlAvailability($(id), ["Waiting for forecast."]);
    for (const cell of ships.querySelectorAll(".course-result")) cell.textContent = "…";
    $("courseHead").children[4].textContent = capture ? "First goal" : "Orbit goal";
    try {
      const flights = proposedFlights();
      const result = await forecast(flights, signal);
      if (signal.aborted || !isCurrent()) return;
      const rows = members.map((member, i) => {
        const id = member.ship.id, path = result.paths.find(p => p.id === id);
        const index = flights.get(id).legs.findIndex(l => l.mode === "orbit");
        const time = path?.transitions?.find(t => t.index === index && t.mode === "orbit")?.time;
        const at = Number.isFinite(time) ? time - observation.time : null;
        const cell = ships.children[i].querySelector(".course-result");
        cell.textContent = at !== null ? eta(at) : path?.failure ? "Failed" : "Unreached";
        cell.dataset.tip = path?.failure?.message || (at === null ? "No goal within forecast." :
          id === capture ? "Capture-ready geometry, not pickup." : "First orbit leg completed.");
        return { member, path, at };
      });
      const fleet = range(rows);
      review.result = { rows, fleet };
      summary.textContent = fleet ? `${eta(fleet.last)} · ${seconds(fleet.gap)}` : "Incomplete";
      const failed = rows.filter(r => r.path?.failure);
      if (failed.length) status.textContent += ` · Forecast failure: ${failed.map(r => `${r.member.ship.name} (${r.path.failure.code})`).join(", ")}`;
      scrub.max = result.end - observation.time;
      scrub.value = fleet?.last ?? scrub.max;
      scrub.disabled = false;
      UI.controlAvailability($("courseNow"), []);
      UI.controlAvailability($("courseLast"), fleet ? [] : ["Not all hulls reached their first goal."]);
      showWindows();
      plot();
    } catch (error) {
      if (signal.aborted || !isCurrent()) return;
      $("courseClock").textContent = `Forecast unavailable: ${error.message}`;
      $("courseRetry").hidden = false;
      for (const cell of ships.querySelectorAll(".course-result")) cell.textContent = "—";
    }
  }
  const seconds = n => `${Number(n.toFixed(2))} s`;
  function showWindows() {
    if (!review.result || review.members.length === 1) return;
    const { rows, fleet } = review.result, out = $("courseGap"), limit = $("courseLimit");
    const groups = review.names.flatMap((name, i) => {
      const subset = rows.filter(r => r.member.group === i);
      return subset.length ? [{ name, i, count: subset.length, ...range(subset) }] : [];
    });
    const lane = at => 100 * (at - fleet.first) / (fleet.gap || 1);
    $("courseLanes").innerHTML = groups.map(g => `<button type="button" data-group="${g.i}" aria-pressed="${review.focus === g.i}" data-tip="Highlight this group on the forecast and in the hull list. Press again for all ships."><span>${UI.escape(g.name)} · ${g.count}</span>` +
      `<span class="course-track">${fleet ? `<i style="left:${lane(g.first)}%;width:${lane(g.last)-lane(g.first)}%"></i>` : ""}</span>` +
      `<b>${g.last == null ? "Incomplete" : eta(g.last)}</b><b>${g.gap == null ? "—" : seconds(g.gap)}</b></button>`).join("");
    const worst = review.separate ? groups.reduce((a, b) => b.gap > a.gap ? b : a) : { ...fleet, name: "Fleet" };
    const valid = Number.isFinite(limit.valueAsNumber) && limit.validity.valid;
    const over = worst.gap - limit.valueAsNumber;
    out.dataset.good = String(!!fleet && valid && over <= 0);
    out.textContent = !fleet ? "Incomplete forecast · gap unknown" : !valid ? "Enter a whole number of seconds, zero or more." :
      `${worst.name} · ${review.separate ? "widest group gap" : "gap"} ${seconds(worst.gap)} · ${over > 0 ? `${seconds(over)} over` : "within limit"}`;
  }
  function setMode(separate) {
    review.separate = separate;
    $("courseFleet").setAttribute("aria-pressed", String(!separate));
    $("courseGroups").setAttribute("aria-pressed", String(separate));
    showWindows();
  }
  $("courseFleet").onclick = () => setMode(false);
  $("courseGroups").onclick = () => setMode(true);
  $("courseLimit").oninput = showWindows;
  function focusGroup(group) {
    review.focus = group;
    for (const button of $("courseLanes").children)
      button.setAttribute("aria-pressed", String(Number(button.dataset.group) === group));
    review.members.forEach((m, i) => ships.children[i].dataset.focus = String(m.group === group));
    if (group != null) ships.querySelector('[data-focus="true"]').scrollIntoView({ block: "nearest" });
    plot();
  }
  $("courseLanes").onclick = e => {
    const button = e.target.closest("button");
    if (button) focusGroup(button.getAttribute("aria-pressed") === "true" ? null : Number(button.dataset.group));
  };
  ships.onchange = e => {
    if (!e.target.matches("select")) return;
    review.members[[...ships.children].indexOf(e.target.parentElement)].group = Number(e.target.value);
    focusGroup(null);
    showWindows();
  };
  function setFrame(local) {
    review.local = local;
    $("courseSystem").setAttribute("aria-pressed", String(!local));
    $("courseLocal").setAttribute("aria-pressed", String(local));
    plot();
  }
  function plot() {
    if (!review.result) return;
    const { observation, body, local, result: { rows } } = review;
    const dt = Number(scrub.value), now = observation.time + dt;
    const { bodies, rules } = observation, pose = (b, time) => Time.bodyPose(bodies, b.id, time);
    const origin = local ? body : bodies.find(b => !b.parentId);
    const radius = local ? Math.max(500, (body.radius + rules.orbitAltitude) * 2.4) :
      Math.max(...review.paths.flat().map(p => Math.hypot(p.x, p.y) / rules.layerScales[p.layer ?? 0]));
    const scale = 256 / radius, ctx = chart.getContext("2d");
    const project = (p, time) => {
      const center = pose(origin, time), ratio = rules.layerScales[p.layer ?? 0];
      return [500 + (p.x / ratio - center.x) * scale, 300 - (p.y / ratio - center.y) * scale];
    };
    const ring = (x, y, r, color) => {
      ctx.strokeStyle = color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    };
    ctx.clearRect(0, 0, chart.width, chart.height);
    ctx.font = "15px " + getComputedStyle(panel).getPropertyValue("--font-data");
    ctx.lineWidth = 1;
    for (const b of bodies) {
      const [x, y] = project(pose(b, now), now);
      if (!local && b.parentId && b.orbitRadius * scale > 6) {
        const parent = bodies.find(p => p.id === b.parentId);
        ring(...project(pose(parent, now), now), b.orbitRadius * scale, "#254256");
      }
      const radius = Math.max(b.id === body.id ? 6 : 3, b.radius * scale);
      if (x + radius < 0 || x - radius > chart.width || y + radius < 0 || y - radius > chart.height) continue;
      UI.mapGlyph(ctx, b, { x, y }, radius, { glow: false, width: 1 });
      if (b.id === body.id) {
        ctx.fillStyle = UI.bodyColor(b); ctx.fillText(b.name, x + (local ? 125 : 15), y - 14);
        if (local) UI.draftOrbit(ctx, x, y, (b.radius + rules.orbitAltitude) * scale);
      }
    }
    const counts = new Map(), gates = new Set();
    if (!local) for (const path of review.paths) for (const p of path.slice(1, -1)) {
      if (gates.has(p.id)) continue;
      gates.add(p.id);
      const [x, y] = project(p, now);
      ctx.strokeStyle = ctx.fillStyle = "#ffbd38";
      ctx.strokeRect(x - 4, y - 4, 8, 8);
      ctx.fillText(`L${p.layer} → L${p.toLayer}`, x - 18, y + 27);
    }
    for (const { member, path, at } of rows) {
      const point = Time.pointAt(path, now);
      const where = !point ? "unavailable" : at !== null && dt >= at ? "goal reached" :
        point.layer ? `L${point.layer}` : "approaching";
      const selected = review.focus == null || review.focus === member.group;
      if (selected) counts.set(where, (counts.get(where) || 0) + 1);
      if (!path) continue;
      let prev;
      ctx.beginPath();
      for (const p of path.points) {
        const q = project(p, p.time);
        if (prev && prev.layer === p.layer && prev.segment === p.segment) ctx.lineTo(...q);
        else ctx.moveTo(...q);
        prev = p;
      }
      ctx.strokeStyle = selected ? "#46aaf478" : "#46aaf418"; ctx.stroke();
      if (point && selected) ring(...project(point, now), 6, "#47edff");
    }
    const bar = 10 ** Math.floor(Math.log10(155 / scale));
    ctx.fillStyle = "#98c3cf"; ctx.fillRect(25, 570, bar * scale, 1);
    ctx.fillText(`${bar.toLocaleString()} km`, 25, 561);
    $("courseClock").textContent = `Forecast · ${eta(dt)}`;
    scrub.setAttribute("aria-valuetext", eta(dt));
    $("coursePlace").textContent = [review.names[review.focus], ...[...counts].map(([where, n]) => `${where}: ${n}`)].filter(Boolean).join(" · ");
  }
  $("courseSystem").onclick = () => setFrame(false);
  $("courseLocal").onclick = () => setFrame(true);
  $("courseRetry").onclick = runForecast;
  scrub.oninput = plot;
  $("courseNow").onclick = () => { scrub.value = 0; plot(); };
  $("courseLast").onclick = () => { if (review.result?.fleet) { scrub.value = review.result.fleet.last; plot(); } };
  options.onchange = e => select(Number(e.target.value));
  ships.onclick = e => {
    const button = e.target.closest("button");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    const id = review.members[button.dataset.crew].ship.id;
    review.capture = review.capture === id ? null : id;
    for (const cell of options.querySelectorAll(".course-result")) cell.textContent = "";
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
