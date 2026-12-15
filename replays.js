(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else { root.ReplayViewer = api; api.start(); }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const root = globalThis;
  const compatible = (a, b) => a.id === b.id && a.layer === b.layer && a.alive === b.alive &&
    JSON.stringify(a.inventory?.map(m => [m.id, m.hp, m.alive, m.cargo])) === JSON.stringify(b.inventory?.map(m => [m.id, m.hp, m.alive, m.cargo]));
  function seekTime(value, duration) {
    const clamped = Math.max(0, Math.min(duration, value));
    // HTML range serialization can round a fractional maximum slightly downward.
    const tolerance = 64 * Number.EPSILON * Math.max(1, Math.abs(duration));
    return clamped > 0 && duration - clamped <= tolerance ? duration : clamped;
  }
  function replayTurn(index, frame) {
    if (Number.isSafeInteger(frame.acceptedTurn)) return frame.acceptedTurn;
    if (index.decisionCadence !== "fixed-planning") return frame.turn ?? null;
    if (frame.time === index.duration && Number.isSafeInteger(index.turn)) return index.turn;
    const { decisions, capture } = index, start = index.startTime ?? 0;
    const initialTurn = index.continuation?.turn ?? (start === 0 ? 0 : null);
    // Older live indexes record the start of each advance, not each internal window.
    if (capture?.mode !== "live" || capture.complete !== true || capture.gaps?.length ||
        !Number.isSafeInteger(initialTurn) || !Number.isSafeInteger(index.turn) || !Array.isArray(decisions) ||
        decisions.length !== index.turn - initialTurn || decisions[0] !== start ||
        !decisions.every((at, i) => Number.isFinite(at) && at <= index.duration && (i === 0 || at > decisions[i - 1]))) return null;
    const boundary = decisions.findLastIndex(at => at <= frame.time);
    return boundary < 0 ? null : initialTurn + boundary;
  }
  function interpolate(before, after, time, reducedMotion = false) {
    if (reducedMotion || !after || after.time <= before.time || time <= before.time + 1e-8 || after.boundary) return { ...before, approximate: false, displayedTime: before.time };
    const fraction = Math.min(1, (time - before.time) / (after.time - before.time));
    const position = (a, b) => ({ ...a, x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
    return { ...before, displayedTime: time, approximate: fraction > 0 && fraction < 1,
      ships: before.ships.map(a => {
        const b = after.ships.find(s => s.id === a.id);
        return b && compatible(a, b) ? position(a, b) : a;
      }), bodies: before.bodies.map(a => {
        const b = after.bodies.find(s => s.id === a.id);
        return b ? position(a, b) : a;
      }) };
  }
  const eventNames = Object.freeze({
    "fleets-arrived": "Fleets arrived", "friendly-rendezvous": "Allied rendezvous",
    "relic-localized": "Relic site located", "cargo-localized": "Cargo located",
    "contact-target-resolved": "Contact target resolved",
    "relic-signal-mobile": "Mobile cargo signal received", "modules-separated": "Modules split off",
    "modules-transferred": "Modules transferred", "module-cue-cleared": "Receiver-local cue cleared",
    "captain-authority-adjusted": "Captain authority adjusted after topology",
    "captain-return-cancelled": "Withdrawal return cancelled",
    "local-fleet-joined": "Local fleet joined",
    "groups-merged": "Ships merged", "modules-merged": "Modules merged",
    "extraction-state-changed": "Capture state changed", "relic-dropped": "Relic dropped", "relic-extracted": "Relic extracted",
    "relic-captured": "Relic captured", "translation": "Gateway transit", "surface-impact": "Surface impact",
    "relic-lost-to-star": "Relic lost to the star",
    "flight-plan-failed": "Flight plan stopped", "translation-failed": "Gateway transit failed",
    "no-capture-hardware": "No capture hardware remains", "reachable-contact": "Reachable contact delivered", "tactical-interrupt": "Encounter interrupted rollout", "drive-burnout": "Drive burned out",
    "warhead-armed": "Strike warheads armed", "combat-warhead-armed": "Strike warheads armed",
    "warhead-fuse-miss": "Strike fuse pass missed", "combat-warhead-fuse-miss": "Strike fuse pass missed",
    "strategic-resumed": "Strategic flight resumed", "flight-mode-change": "Flight mode changed",
    "flight-leg-complete": "Flight leg completed", "time-limit": "Time limit reached",
    "simulated-time-limit": "Time limit reached", concession: "Match conceded",
    "relic-acquired": "Relic acquired", "ship-merged": "Ships merged", "ship-separated": "Ship split off",
    "combat-adaptive-source-phase": "Emission phase changed", "combat-modules-regrouped": "Combat modules regrouped",
    "combat-late-report": "Late report received", "combat-drive-burnout": "Drive burned out", "combat-association-rejected": "Contact association rejected",
    "combat-targeter-cue": "Targeting cue received", "combat-report-sent": "Sensor report sent",
    "combat-coordination-delivered": "Coordination received", "combat-coordination-sent": "Coordination sent",
    "combat-report-delivered": "Sensor report received", "combat-range-rejected": "Range estimate rejected",
    "combat-cue": "Bearing cue received", "combat-association": "Return associated", "combat-track": "Contact tracked",
    "combat-detect": "Contact detected", "combat-friendly-navigation": "Allied navigation received", "combat-friendly-navigation-ended": "Allied hull lost: navigation ended",
    "combat-launch-inhibited": "Payload launch blocked", "combat-payload-launched": "Payload launched",
    "combat-guidance": "Guidance adjusted", "combat-fire-inhibited": "Laser firing blocked",
    "combat-fire-withheld": "Laser shot withheld", "combat-fire": "Laser fired", "combat-allocation": "Fire allocation changed",
    "combat-target-unresolved": "Target cue unresolved",
    "combat-engaged-interposer": "Enemy interposer engaged", "combat-track-merged": "Contact hypotheses merged",
    "combat-kill": "Ship destroyed", "combat-module-destroyed": "Module destroyed", "combat-neutralized": "Warhead neutralized",
    "combat-damage": "Damage received", "combat-light-received": "Own hardware intercepted energy", "combat-blast": "Warhead detonated", "combat-beam-occulted": "Laser intercepted",
    "combat-surface-absorbed": "Ship struck a surface", "combat-proximity-trigger": "Proximity fuse triggered",
    "combat-shield": "Shield absorbed a hit", "combat-translation": "Combat gateway transit",
    "combat-miss": "Laser pulse expired", "combat-orders-locked": "Combat orders sealed",
  });
  const titleCase = value => String(value ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").replace(/\b[a-z]/g, c => c.toUpperCase());
  const eventName = type => Object.hasOwn(eventNames, type) ? eventNames[type] : titleCase(type) || "Event";
  function eventKind(type) {
    if (/extract(?:ed)?$|score|time-limit/.test(type)) return "extraction";
    if (/translation/.test(type)) return "gateway";
    if (/combat|damage|destroy|surface-impact/.test(type)) return "combat";
    if (/captur|acquir|pickup|extraction-state/.test(type)) return "capture";
    if (/interrupt|strategic-resumed|failed/.test(type)) return "interrupt";
    if (/arrived/.test(type)) return "arrival";
    return "other";
  }
  const eventGlyphs = { extraction: "escape", combat: "laser", capture: "capture", gateway: "translate",
    interrupt: "pause", arrival: "assembly", other: "waypoint" };
  function eventDescription(event) {
    return `${eventName(event.type)}${["a", "b"].includes(event.side) ? ` · Side ${event.side.toUpperCase()}` : ""}`;
  }
  const pastEvents = (events = [], time, start = 0) => events.filter(e => Number.isFinite(e.time) && e.time >= start && e.time <= time);
  function effectsAt(index, perspective, time) {
    if (index?.effectsVersion !== 1) return [];
    const stream = index.effects?.[perspective] || [];
    // Streams are sorted by their visibility boundary. Scrubbing recomputes from
    // the requested epoch; playback never remembers a future flash.
    let low = 0, high = stream.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((stream[middle].visibleAt ?? stream[middle].time) <= time) low = middle + 1;
      else high = middle;
    }
    const active = [];
    for (let i = low - 1; i >= 0; i--) {
      const effect = stream[i], at = effect.visibleAt ?? effect.time;
      if (time - at >= 1) break;
      if (Number.isFinite(effect.time) && effect.time <= time &&
          time - at < Math.min(1, effect.duration ?? 1) &&
          (perspective === "truth" || !effect.truthOnly && (!effect.side || effect.side === perspective)))
        active.push({ ...effect, age: time - at });
    }
    return active.reverse();
  }
  function reachedEvent(events, time, reachedTime, direction, start = 0) {
    const reached = pastEvents(events, reachedTime, start);
    return direction < 0 ? reached.findLast(e => e.time < time) : reached.find(e => e.time > time);
  }
  function eventTicks(events, time, duration, start = 0, width = 1000) {
    const bins = new Map(), span = Math.max(1, duration - start);
    for (const event of pastEvents(events, time, start)) {
      const percent = Math.max(0, Math.min(100, (event.time - start) / span * 100));
      const bin = Math.floor(percent / 100 * Math.max(28, width) / 28);
      if (!bins.has(bin)) bins.set(bin, { time: event.time, percent, kind: eventKind(event.type), events: [] });
      bins.get(bin).events.push(event);
    }
    return [...bins.values()];
  }
  function outcomeData(index) {
    const completed = index.terminalReason !== "defect_reported" &&
      (index.completed === true || index.completed !== false && index.status === "complete");
    const winner = index.outcome?.winner ?? index.winner;
    const result = !completed ? "Unfinished" : winner === "draw" ? "Draw" :
      ["a", "b"].includes(winner) ? `Side ${winner.toUpperCase()} won` : "Completed";
    const terminal = index.outcome?.reason ?? index.terminalReason ?? index.finalState?.terminalReason;
    const reason = index.terminalReason === "defect_reported" ? "Game defect reported · unfinished" : !completed ? "Archive ends before a result" :
      terminal ? ({ "time-limit": "Time limit reached", "simulated-time-limit": "Time limit reached", time_limit: "Time limit reached",
        "extraction-target": "Extraction target reached", "relic-extracted": "Extraction target reached",
        "no-capture-hardware": "No capture hardware remains",
        "relic-lost-to-star": "Remaining relics lost to the star" }[terminal] || titleCase(terminal)) : "Reason unavailable";
    const finite = n => typeof n === "number" && Number.isFinite(n) && n >= 0;
    const tally = values => ["a", "b"].map(s => `${s.toUpperCase()} ${finite(values?.[s]) ? values[s] : "—"}`).join(" · ");
    const rows = [
      { label: "Reason", value: reason },
      { label: "Simulated time", value: finite(index.duration) ? `${index.duration.toFixed(1)} s` : "—", measurement: true },
      { label: "Extractions", value: tally(index.outcome?.score ?? index.finalScore), measurement: true },
    ];
    if (completed && index.outcome?.message) rows.push({ label: "Explanation", value: index.outcome.message });
    const destroyed = index.outcome?.materielDestroyed ?? index.outcome?.materialScore;
    if (completed && destroyed && ["a", "b"].some(s => finite(destroyed[s])))
      rows.push({ label: "Materiel destroyed", value: tally(destroyed), measurement: true });
    return { result, completed, rows };
  }
  function preferences(storage) {
    const get = key => { try { return storage?.getItem(key); } catch { return null; } };
    const set = (key, value) => { try { storage?.setItem(key, String(value)); } catch { /* Playback works without local storage. */ } };
    return { forensic: get("cbeams.replay.forensic") === "true",
      setForensic(value) { this.forensic = !!value; set("cbeams.replay.forensic", this.forensic); } };
  }
  const keyTypes = /translation|separat|merg|dock|acquir|captur|pickup|extract|score|destroy|damage|kill|fire|shield|blast|mode|failed|flight-leg|tactical|strategic|complete|lost|arrived|time-limit/;
  const nextEvent = (events, time) => events.find(e => e.time > time + 1e-7 && keyTypes.test(e.type));
  const cargoCarrier = (ships, moduleId) => ships.find(s => s.inventory?.some(m => m.id === moduleId && m.cargo));
  function visibleFacings(ship, perspective) {
    return perspective === "truth" || ship.side === perspective ? ship.facings || [] : [];
  }
  function drawFacings(ctx, p, ship, perspective, rotation, sensorChannels) {
    const seen = new Set();
    ctx.save();
    for (const f of visibleFacings(ship, perspective)) {
      const shield = f.type === "shield", sensor = f.type === "sensor";
      const full = f.width >= 2 * Math.PI - .0001;
      if (ship.alive === false || f.state === "destroyed" || !Number.isFinite(f.heading) ||
          !Number.isFinite(f.width) || f.width <= 0 || full && !sensor ||
          !shield && f.state !== "on") continue;
      const unknown = sensor && sensorChannels === "legacy-unavailable";
      const active = sensor && !unknown && f.channel === "active";
      const signature = JSON.stringify([f.type, full ? 0 : f.heading, full ? 0 : f.width, f.state, unknown ? "unknown" : f.channel]);
      if (seen.has(signature)) continue;
      seen.add(signature);
      const radius = shield ? 14 : sensor ? active ? 38 : 44 : f.type === "deceiver" ? 30 : 24;
      const heading = -(f.heading + rotation), from = heading - f.width / 2, to = heading + f.width / 2;
      ctx.strokeStyle = shield ? "#ffbd38" : sensor ? "#00e5ff" : f.type === "deceiver" ? "#b482ff" : "#efa17c";
      ctx.lineWidth = shield ? 2.5 : sensor ? active ? 1.25 : 1.2 : 1;
      ctx.globalAlpha = sensor ? active ? .75 : .65 : f.state === "on" ? .85 : .38;
      ctx.setLineDash(unknown ? [6, 3] : sensor && !active ? [2, 4] : f.state !== "on" || f.type === "deceiver" ? [3, 3] : []);
      ctx.beginPath();
      if (!shield && !full) {
        ctx.moveTo(p.x + Math.cos(from) * 7, p.y + Math.sin(from) * 7);
        ctx.lineTo(p.x + Math.cos(from) * radius, p.y + Math.sin(from) * radius);
      }
      ctx.arc(p.x, p.y, radius, full ? 0 : from, full ? 2 * Math.PI : to);
      if (!shield && !full) {
        ctx.moveTo(p.x + Math.cos(to) * radius, p.y + Math.sin(to) * radius);
        ctx.lineTo(p.x + Math.cos(to) * 7, p.y + Math.sin(to) * 7);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function publicSites(frame) {
    return (frame?.publicRelicSites || []).filter(site => site.knowledge === "public-starting-site" &&
      site.initialEpoch === 0 && site.initialEpoch <= frame.time && frame.bodies.some(body => body.id === site.bodyId));
  }
  function terminalLabel(frame, legacyWinner) {
    if (frame?.phase !== "complete" || frame.outcome?.time > frame.time) return "";
    const outcome = frame.outcome, winner = outcome?.winner ?? legacyWinner;
    const result = winner === "draw" ? " · draw" : ["a", "b"].includes(winner) ? ` · Side ${winner.toUpperCase()} won` : "";
    const reason = outcome?.reason === "simulated-time-limit" ? " · TIME LIMIT" :
      outcome?.reason === "concession" ? " · concession" :
      outcome?.message ? ` · ${outcome.message}` : "";
    const material = outcome?.materialScore;
    const ranking = outcome?.ranking !== "scenario" && material && Number.isFinite(material.a) && Number.isFinite(material.b) ?
      ` · rank: relics then material A:B ${material.a}:${material.b} (destroyed opposing non-warhead pts; warheads 0)` : "";
    return ` · complete${result}${reason}${ranking}`;
  }
  function activeIntent(ship) {
    const flight = ship.flight || { mode: "coast" };
    if (flight.mode !== "sequence") return flight;
    if (ship.flightProgress?.status === "failed") return { mode: "coast" };
    if (ship.flightProgress?.status === "complete") {
      const last = flight.legs.at(-1);
      return ["orbit", "rendezvous", "waypoint"].includes(last.mode) ? last : { mode: "coast" };
    }
    return flight.legs[ship.flightProgress?.index || 0] || { mode: "coast" };
  }
  async function start() {
    const basePath = window.CBEAMS_BUILD?.basePath || "", publicHosted = window.CBEAMS_BUILD?.publicHosted === true;
    const $ = id => document.getElementById(id), ui = root.TacticalUI, escape = ui.escape;
    for (const button of document.querySelectorAll("[data-icon]")) {
      button.innerHTML = ui.icon(button.dataset.icon) + (button.classList.contains("labelled-icon") ? "<span>Forensic</span>" : "");
    }
    for (const control of document.querySelectorAll("[title]")) control.dataset.tip = control.title;
    ui.installHelp(); ui.guardAvailability(document);
    let storage; try { storage = root.localStorage; } catch { /* Local preferences are optional. */ }
    const prefs = preferences(storage), motion = root.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motion.matches;
    document.body.dataset.reducedMotion = String(reducedMotion);
    const map = $("map"), ctx = map.getContext("2d"), camera = { x: 0, y: 0, scale: 0.00004 };
    let index = null, matchId = null, postmortem = false, time = 0, frame = null, playing = false, selected = null, follow = false;
    let perspective = "a", layer = 0, loading = false, loadSerial = 0, controller = null, drag = null, lastTick = 0, followCargo = null;
    let tickSignature = "", tickCursor = -1, rawSignature = "";
    let terminalCollapsed = false, returnTime = null, facings = true;
    const pages = new Map(), inFlight = new Map(), past = new Map(), reachedTimes = new Map();
    const orientations = new Map();
    const rotation = () => perspective === "truth" ? 0 : orientations.get(perspective) || 0;
    let resultSignature = "";
    const atEnd = () => !!frame && time === index.duration && frame.time === time;
    const terminalReached = () => atEnd() && !postmortem && frame.phase === "complete" &&
      !((frame.outcome ?? index.outcome)?.time > time);
    const resultCollapsed = () => !atEnd() || terminalCollapsed;
    function disclosure() {
      const collapsed = resultCollapsed();
      document.body.dataset.forensic = String(prefs.forensic);
      $("forensic").setAttribute("aria-pressed", String(prefs.forensic));
      $("forensicPanel").hidden = !prefs.forensic || !index;
      $("outcome").classList.toggle("collapsed", collapsed);
      $("outcomeToggle").setAttribute("aria-expanded", String(!collapsed));
      $("outcome").classList.toggle("jump", !atEnd());
      const label = !frame && returnTime !== null ? `Back to ${returnTime.toFixed(1)} s` :
        !atEnd() ? postmortem ? "Skip to last frame" : "Skip to final result" :
        terminalReached() ? "Final result" : "End of recording";
      $("outcomeToggle").firstElementChild.textContent = label;
      $("backToTime").hidden = returnTime === null;
      $("backToTime").textContent = returnTime === null ? "" : `Back to ${returnTime.toFixed(1)} s`;
      $("outcomeDetails").hidden = collapsed;
    }
    function resultCard() {
      $("outcome").hidden = !index || (!frame && returnTime === null);
      if (index && !resultCollapsed()) {
        const terminal = terminalReached();
        const recorded = terminal ? frame.outcome ?? index.outcome : null;
        const outcome = outcomeData({ ...index, completed: terminal, finalScore: frame.score,
          outcome: recorded && { ...recorded, score: frame.score } });
        const signature = JSON.stringify(outcome);
        if (signature !== resultSignature) {
          resultSignature = signature;
          $("outcome").dataset.result = outcome.completed ? "complete" : "unfinished";
          $("outcomeResult").textContent = outcome.result;
          $("outcomeRows").innerHTML = outcome.rows.map(row => `<dt>${escape(row.label)}</dt><dd${row.measurement ? ' class="measurement"' : ""}>${escape(row.value)}</dd>`).join("");
        }
      } else if (!index || resultCollapsed()) {
        resultSignature = "";
        delete $("outcome").dataset.result;
        $("outcomeResult").textContent = "";
        $("outcomeRows").replaceChildren();
      }
      disclosure();
    }
    function timeline() {
      const events = index?.events?.[perspective] || [], ticks = index ? eventTicks(events, time, index.duration, index.startTime ?? 0, $("eventTicks").clientWidth) : [];
      const signature = JSON.stringify([perspective, ticks]);
      if (signature !== tickSignature) {
        const focused = document.activeElement?.closest(".event-tick")?.dataset.time;
        $("eventTicks").replaceChildren(...ticks.map((tick, n) => {
          const button = document.createElement("button");
          button.className = "event-tick" + (tick.events.length > 1 ? " multi" : "");
          button.dataset.time = tick.time; button.dataset.kind = tick.kind;
          button.style.left = tick.percent + "%";
          const description = tick.events.slice(0, 3).map(e => `${e.time.toFixed(1)} s · ${eventDescription(e)}`).join("\n") +
            (tick.events.length > 3 ? `\n${tick.events.length - 3} more past events` : "");
          button.dataset.tip = description; button.setAttribute("aria-label", description);
          button.innerHTML = ui.icon(eventGlyphs[tick.kind]).replace(/ style="color:[^"]*"/g, "");
          button.onfocus = () => { tickCursor = n; };
          button.onclick = () => { play(false); seek(tick.time); };
          button.onkeydown = e => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault(); e.stopPropagation(); browseTick(e.key === "ArrowLeft" ? -1 : 1);
            }
          };
          return button;
        }));
        if (focused) {
          const target = [...$("eventTicks").children].find(b => b.dataset.time === focused);
          if (target) target.focus({ preventScroll: true }); else $("scrub").focus({ preventScroll: true });
        }
        tickCursor = Math.min(tickCursor, ticks.length - 1);
        tickSignature = signature;
      }
      if (prefs.forensic) {
        const raw = JSON.stringify(pastEvents(events, time, index?.startTime ?? 0), null, 2);
        if (raw !== rawSignature) { $("rawEvents").textContent = raw; rawSignature = raw; }
      }
    }
    function browseTick(direction) {
      const ticks = [...$("eventTicks").children];
      if (!ticks.length) return;
      tickCursor = tickCursor < 0 ? direction > 0 ? 0 : ticks.length - 1 :
        Math.max(0, Math.min(ticks.length - 1, tickCursor + direction));
      ticks[tickCursor].focus({ preventScroll: true });
    }
    function availability() {
      const noReplay = index ? [] : ["Open a replay first."];
      for (const id of ["fit", "play", "previous", "next", "event", "scrub", "eventKind", "layer", "perspective"])
        ui.controlAvailability($(id), noReplay);
      for (const id of ["focus", "follow"]) ui.controlAvailability($(id), [...noReplay, ...(selected ? [] : ["Select an object on the map."])]);
      ui.controlAvailability($("facings"), [...noReplay, ...(frame?.ships.length &&
        !frame.ships.some(s => Object.hasOwn(s, "facings")) ? ["This archive's pinned reader did not publish hardware facings."] : [])]);
    }
    disclosure(); availability(); timeline();
    function rotate(p, inverse = false) {
      const a = rotation() * (inverse ? -1 : 1);
      return { x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) };
    }
    function world(p) {
      const d = rotate({ x: (p.x - size.width / 2) / camera.scale, y: -(p.y - size.height / 2) / camera.scale }, true);
      return { x: camera.x + d.x, y: camera.y + d.y };
    }
    let size = { width: innerWidth, height: innerHeight }, generationTimer;
    function status(message, error = false) { $("status").textContent = message; $("status").classList.toggle("error", error); }
    const perspectiveName = () => perspective === "truth" ? "TRUTH · post-match" : `Side ${perspective.toUpperCase()} · delivered evidence`;
    function perspectiveLabel() {
      const capture = index?.capture;
      const gap = capture?.gaps?.length || capture?.complete === false;
      return `${postmortem ? "UNFINISHED POSTMORTEM · " : ""}${perspectiveName()}${gap ? " · Replay gap" : ""}${index?.sensorChannels === "legacy-unavailable" ? " · LEGACY CAPTURE · sensor channels unavailable" : ""}`;
    }
    function clearFrame() {
      frame = null; $("selection").hidden = true; $("eventLabel").textContent = "";
      resultCard();
      $("clock").textContent = index ? `${time.toFixed(1)} / ${index.duration.toFixed(1)} s` : "0 s";
      $("score").textContent = "A — : — B"; $("epoch").textContent = "Loading epoch";
      status(`${postmortem ? "UNFINISHED POSTMORTEM · " : ""}Seeking…`); draw();
    }
    async function request(route, options = {}) {
      const response = await fetch(`${basePath}/api/replays${route}`, options);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Replay request failed (${response.status}).`);
      return data;
    }
    const matchRoute = route => `/${matchId}${route}`;
    function play(value) {
      playing = !!value && !!index;
      $("play").innerHTML = ui.icon(playing ? "pause" : "play"); $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
      lastTick = performance.now();
    }
    async function history() {
      $("archiveDialog").showModal();
      $("archiveStatus").textContent = "Loading local archives…";
      try {
        const data = await request($("unfinished").checked ? "?unfinished=1" : "");
        $("matches").replaceChildren();
        const diagnostics = data.diagnostics || [];
        $("archiveStatus").textContent = (data.matches.length ? "" : "No completed replays available.") +
          (diagnostics.length ? ` ${diagnostics.length} archive error${diagnostics.length === 1 ? "" : "s"} below; these replays could not be listed.` : "");
        for (const entry of data.matches) {
          const button = document.createElement("button");
          button.setAttribute("aria-current", String(entry.id === matchId));
          const outcome = entry.terminalReason === "defect_reported" ? "UNFINISHED · GAME DEFECT REPORTED" :
            entry.status === "unfinished" ? "UNFINISHED" : "Replay";
          button.innerHTML = `${escape(new Date(entry.createdAt).toLocaleString())} · ${escape(outcome)}<small>Turn ${escape(entry.turn)}${Number.isFinite(entry.duration) ? ` · ${entry.duration.toFixed(1)} s` : ""}</small><small data-forensic>Seed ${escape(entry.seed)} · build ${escape(entry.sourceHash?.slice(0, 12))}<br>${escape(entry.id)}</small>`;
          button.onclick = () => {
            $("archiveDialog").close(); load(entry.id);
          };
          $("matches").append(button);
        }
        if (diagnostics.length) {
          const errors = document.createElement("section");
          errors.setAttribute("role", "alert");
          const heading = document.createElement("h3"); heading.textContent = "Archive errors"; errors.append(heading);
          for (const diagnostic of diagnostics) {
            const paragraph = document.createElement("p"), identifier = document.createElement("small");
            identifier.textContent = diagnostic.id; identifier.dataset.forensic = "";
            paragraph.append(identifier, document.createTextNode(diagnostic.error)); errors.append(paragraph);
          }
          $("matches").append(errors);
        }
      } catch (error) { $("archiveStatus").textContent = error.message; }
    }
    async function page(number, side = perspective) {
      const key = `${side}:${number}`;
      if (pages.has(key)) return pages.get(key);
      if (inFlight.has(key)) return inFlight.get(key);
      const serial = loadSerial;
      const promise = request(matchRoute(`/chunks/${side}/${number}`), { signal: controller.signal }).then(data => {
        if (serial !== loadSerial) return [];
        pages.set(key, data);
        if (pages.size > 4) pages.delete(pages.keys().next().value);
        inFlight.delete(key);
        return data;
      }).catch(error => { inFlight.delete(key); throw error; });
      inFlight.set(key, promise); return promise;
    }
    function crossesGap(from, to) {
      return index.capture?.gaps?.some(g => to > (g.from ?? -Infinity) && from < (g.to ?? Infinity));
    }
    async function seek(value) {
      if (!index) return;
      time = Math.max(index.startTime ?? 0, seekTime(value, index.duration));
      if (time < index.duration) { terminalCollapsed = false; returnTime = null; }
      $("scrub").value = time;
      timeline();
      $("eventLabel").textContent = "";
      if (frame?.time > time) clearFrame();
      const serial = loadSerial, requestedTime = time, side = perspective;
      let n = index.chunks.findLastIndex(c => c.start <= time);
      n = Math.max(0, n);
      loading = true;
      try {
        let samples = await page(n, side);
        if (serial !== loadSerial) return;
        if (n > 0 && (!samples.length || time < samples[0].time)) samples = [...await page(n - 1, side), ...samples];
        if (serial !== loadSerial) return;
        if (n + 1 < index.chunks.length && time >= samples.at(-1)?.time) samples = [...samples, ...await page(n + 1, side)];
        const opening = side !== "truth" && !orientations.has(side) ? (await page(0, side)).find(f => f.time <= requestedTime && f.ships.length) : null;
        if (serial !== loadSerial || side !== perspective || requestedTime !== time) return;
        const before = samples.findLast(f => f.time <= time);
        const after = samples.find(f => f.time > time);
        if (!before || (before.time !== time && (time === index.duration || crossesGap(before.time, time)))) {
          clearFrame();
          $("epoch").textContent = "Replay gap · no frame";
          status(perspectiveLabel());
          return;
        }
        const discontinuity = after && crossesGap(before.time, after.time);
        frame = interpolate(before, discontinuity ? null : after, time, reducedMotion);
        reachedTimes.set(side, Math.max(requestedTime, reachedTimes.get(side) ?? index.startTime ?? 0));
        if (opening) {
          const own = opening.ships.filter(s => !s.side || s.side === side);
          if (own.length) orientations.set(side, Math.PI - Math.atan2(own.reduce((n, s) => n + s.y, 0), own.reduce((n, s) => n + s.x, 0)));
        }
        remember(samples.filter(f => f.time <= time));
        render();
        if (n + 1 < index.chunks.length) page(n + 1, side).catch(() => {});
      } catch (error) { if (error.name !== "AbortError") { status(error.message, true); play(false); } }
      finally { if (serial === loadSerial) loading = false; }
    }
    function remember(samples) {
      for (const f of samples) for (const s of f.ships) {
        const key = `${perspective}:${s.id}`, trail = past.get(key) || [];
        if (!trail.some(p => p.time === f.time)) trail.push({ time: f.time, x: s.x, y: s.y, layer: s.layer ?? 0, boundary: f.boundary });
        trail.sort((a, b) => a.time - b.time);
        if (trail.length > 2000) trail.splice(0, trail.length - 2000);
        past.set(key, trail);
      }
    }
    async function load(id) {
      play(false); clearTimeout(generationTimer); controller?.abort(); controller = new AbortController();
      loadSerial++; pages.clear(); past.clear(); inFlight.clear(); orientations.clear(); reachedTimes.clear(); frame = null; index = null; selected = null;
      terminalCollapsed = false; returnTime = null; time = 0;
      tickCursor = -1; tickSignature = ""; rawSignature = "";
      $("rawEvents").textContent = ""; $("selection").hidden = true;
      resultCard(); availability(); timeline(); clearFrame();
      matchId = id; postmortem = false;
      follow = false; followCargo = null; $("follow").setAttribute("aria-pressed", "false");
      const serial = loadSerial;
      const url = new URL(location.href); url.searchParams.set("id", id);
      url.searchParams.delete("postmortem");
      root.history.replaceState(null, "", url);
      status(publicHosted ? "Loading retained replay…" : "Verifying archived source and reconstructing motion…");
      const abortButton = document.createElement("button"); abortButton.className = "labelled-icon";
      abortButton.innerHTML = ui.icon("close") + (publicHosted ? "<span>Cancel loading</span>" : "<span>Cancel generation</span>");
      abortButton.onclick = async () => {
        clearTimeout(generationTimer); loadSerial++; controller.abort();
        if (!publicHosted) await request(matchRoute("/cancel"), { method: "POST" });
        status(`${publicHosted ? "Loading" : "Generation"} cancelled. Choose a replay to retry.`); abortButton.remove();
      };
      $("transport").append(abortButton);
      async function poll(result) {
        if (serial !== loadSerial) { abortButton.remove(); return; }
        if (result.status === "error") { abortButton.remove(); throw new Error(result.error); }
        if (result.status === "gap") {
          abortButton.remove();
          status(`Replay gap: ${result.error || "No retained frames are available for this match."}`);
          return;
        }
        if (result.status === "ready") {
          abortButton.remove(); index = result.index; postmortem = !outcomeData(index).completed; $("scrub").max = index.duration;
          $("scrub").min = index.startTime ?? 0;
          for (const option of $("layer").options) option.disabled = Number(option.value) >= index.layers.length;
          $("source").textContent = `Match ${index.id}\nSource ${index.sourceHash}\nTerminal digest ${index.stateHash}\nDeterminism verification: ${index.verification?.status ?? (index.verified ? "passed" : "not-run")}\nWarnings: ${index.verification?.warnings?.map(w => w.code).join(", ") || "none"}\nDiagnostic publication: ${index.diagnosticPublication ?? "not recorded"}\n${index.frames} frames · ${(index.compressedBytes / 1048576).toFixed(2)} MiB · ${(index.generationMs / 1000).toFixed(1)} s generation\n${index.sampling}`;
          if (index.continuation) $("source").textContent += `\nContinuation of ${index.continuation.matchId} at turn ${index.continuation.turn}; earlier history remains in the original replay.`;
          resultCard(); availability();
          await seek(index.startTime ?? 0);
          layer = frame?.ships.find(isActor)?.layer ?? 0;
          $("layer").value = layer; render(); fit();
          root.dispatchEvent(new CustomEvent("replayready"));
          return;
        }
        if (publicHosted && result.status !== "generating")
          throw new Error(result.error || "Replay gap: no retained frames are available for this match.");
        status(publicHosted ? "Waiting for retained replay frames…" :
          `Reconstructing original physics · ${Math.min(99, Math.round((result.progress || 0) * 100))}% · ${(result.time || 0).toFixed(1)} s · ${result.frames || 0} samples`);
        generationTimer = setTimeout(async () => {
          try { await poll(await request(matchRoute(""))); } catch (error) { abortButton.remove(); status(error.message, true); }
        }, 700);
      }
      try { await poll(await request(matchRoute(publicHosted ? "" : "/generate"),
        { method: publicHosted ? "GET" : "POST", signal: controller.signal })); }
      catch (error) { abortButton.remove(); if (error.name !== "AbortError") status(error.message, true); }
    }
    const point = object => {
      const p = rotate({ x: object.x - camera.x, y: object.y - camera.y });
      return { x: size.width / 2 + p.x * camera.scale, y: size.height / 2 - p.y * camera.scale };
    };
    const isActor = s => s.alive !== false && s.inventory?.length !== 0;
    function visibleObjects() {
      if (!frame) return [];
      return [...frame.ships.filter(s => (s.layer ?? 0) === layer),
        ...(layer === 0 ? frame.bodies.map(b => ({ ...b, body: true, layer: 0 })) : [])];
    }
    function selectableObjects() {
      if (!frame) return [];
      const cargo = perspective === "truth" ? (frame.relics || []).map((r, n) => ({
        ...r, id: `truth-relic-${n}`, relicObject: true, layer: r.layer ?? 0,
      })).filter(r => !["extracted", "lost"].includes(r.kind)) :
        (frame.relic?.mobile?.tracks || []).filter(t => t.fix).map(t => ({
          ...t.fix, id: `cargo-evidence:${t.id}`, evidenceObject: true, layer: t.fix.layer ?? 0,
        }));
      return [...visibleObjects(), ...cargo.filter(c => c.layer === layer && Number.isFinite(c.x) && Number.isFinite(c.y))];
    }
    function safeRect() {
      const tools = document.querySelector(".tools").getBoundingClientRect(), bottom = $("transport").getBoundingClientRect().top - 16;
      const base = { left: 16, right: size.width - 16, top: Math.max(tools.bottom + 34, $("status").getBoundingClientRect().bottom + 12), bottom };
      let safe = base;
      for (const panel of [$("outcome"), $("selection"), $("forensicPanel")]) {
        if (panel.hidden) continue;
        const p = panel.getBoundingClientRect();
        if (p.right <= safe.left || p.left >= safe.right || p.bottom <= safe.top || p.top >= safe.bottom) continue;
        const choices = [
          { ...safe, right: Math.min(safe.right, p.left - 16) },
          { ...safe, left: Math.max(safe.left, p.right + 16) },
          { ...safe, bottom: Math.min(safe.bottom, p.top - 16) },
          { ...safe, top: Math.max(safe.top, p.bottom + 16) },
        ].filter(r => r.right - r.left >= 60 && r.bottom - r.top >= 60);
        safe = choices.sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top))[0] || safe;
      }
      return safe;
    }
    function fit() {
      const rect = safeRect(), width = rect.right - rect.left, height = rect.bottom - rect.top;
      const objects = visibleObjects().filter(s => s.body || isActor(s));
      if (!objects.length) {
        camera.x = camera.y = 0;
        camera.scale = Math.min(size.width, size.height) / (2.3 * 17000000 * (index?.layers[layer] || 1));
      } else {
        const projected = objects.map(o => rotate(o)), xs = projected.map(o => o.x), ys = projected.map(o => o.y);
        const centre = rotate({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, true);
        camera.x = centre.x; camera.y = centre.y;
        camera.scale = Math.min(width / Math.max(1000, Math.max(...xs) - Math.min(...xs)),
          Math.max(60, height) / Math.max(1000, Math.max(...ys) - Math.min(...ys))) * 0.83;
      }
      const offset = rotate({ x: ((rect.left + rect.right) / 2 - size.width / 2) / camera.scale,
        y: -((rect.top + rect.bottom) / 2 - size.height / 2) / camera.scale }, true);
      camera.x -= offset.x; camera.y -= offset.y;
      draw();
    }
    function focus() {
      const object = selectableObjects().find(o => o.id === selected);
      if (object) {
        const rect = safeRect();
        const offset = rotate({ x: ((rect.left + rect.right) / 2 - size.width / 2) / camera.scale,
          y: -((rect.top + rect.bottom) / 2 - size.height / 2) / camera.scale }, true);
        camera.x = object.x - offset.x; camera.y = object.y - offset.y;
        draw();
      }
    }
    function protectMap() {
      if (!frame) return;
      const panels = [$("outcome"), $("selection"), $("forensicPanel")].filter(p => !p.hidden).map(p => p.getBoundingClientRect());
      if (visibleObjects().some(o => {
        const p = point(o);
        return panels.some(r => p.x >= r.left - 120 && p.x <= r.right + 16 && p.y >= r.top - 16 && p.y <= r.bottom + 24);
      })) fit();
    }
    function details() {
      const object = selectableObjects().find(o => o.id === selected);
      $("selection").hidden = !object;
      if (!object) return;
      if (object.body) {
        const starting = publicSites(frame).some(site => site.bodyId === object.id);
        $("selection").innerHTML = `<h3>${escape(object.name || object.id)}</h3><p>Public orbital body · layer 0</p>${starting ?
          "<p>◇ PUBLIC START t0 · static starting knowledge; current occupancy unknown. Not a pickup, enemy route or cargo report.</p>" : ""}<p>Radius ${Number(object.radius || 0).toFixed(1)} km</p>`; return;
      }
      if (object.evidenceObject) {
        $("selection").innerHTML = `<h3>Delivered cargo estimate</h3><p>Epoch ${Number(object.epoch ?? frame.time).toFixed(1)} s · age ${Number(object.age ?? frame.time - (object.epoch ?? frame.time)).toFixed(1)} s</p><p data-tip="Delivered estimate only; no true carrier identity or hull inventory." tabindex="0">±${Number(object.positionSigma || 0).toPrecision(3)} km · ${object.stale ? "historical / stale" : "delivered evidence"}</p>`;
        return;
      }
      if (object.relicObject) {
        const owner = object.moduleId ? cargoCarrier(frame.ships, object.moduleId) : frame.ships.find(s => s.id === object.carrierId);
        $("selection").innerHTML = `<h3>Relic · ${escape(object.kind)}</h3><p>Post-match truth · actual frame ${frame.time.toFixed(1)} s</p>${owner ? `<p>Physical carrier ${escape(owner.id)}${object.moduleId ? ` · module ${escape(object.moduleId)}` : ""}</p>` : ""}`;
        return;
      }
      const count = object.inventory?.length || 0;
      const active = isActor(object);
      const intent = activeIntent(object);
      const disclosed = $("selection").querySelector("[data-forensic]")?.open;
      const facingDisclosed = $("selection").querySelector("[data-facing-details]")?.open;
      const focusedCargo = document.activeElement?.dataset.followCargo;
      const inventory = (object.inventory || []).map(m => {
        const condition = m.alive === false || Number.isFinite(m.hp) && m.hp <= 0 ? "destroyed" :
          m.hp < m.maxHp ? "damaged" : m.hp > 0 || m.alive === true ? "operational" : "unrecorded";
        const contents = `${ui.icon(m.type)}${m.cargo ? ui.icon("capture") : ""}<span>${Number.isFinite(m.hp) ? m.hp.toFixed(0) : "?"}</span>`;
        const hp = Number.isFinite(m.hp) ? ` · ${m.hp}${Number.isFinite(m.maxHp) ? `/${m.maxHp}` : ""} HP` : "";
        const title = escape(`${ui.glyphs[m.type]?.[0] || m.type} · ${condition}${hp}${prefs.forensic ? ` · ${m.id}` : ""}`);
        return m.cargo ? `<button class="module-pip cargo ${condition}" data-follow-cargo="${escape(m.id)}" data-tip="Follow this cargo · ${title}" aria-label="Follow cargo in ${escape(m.id)}">${contents}</button>` :
          `<span class="module-pip ${condition}" data-tip="${title}" aria-label="${title}" tabindex="0">${contents}</span>`;
      }).join("");
      const facingRows = visibleFacings(object, perspective).map(f => {
        const degrees = value => Number.isFinite(value) ? `${(value * 180 / Math.PI).toFixed(1)}°` : "unresolved";
        const channel = f.type === "sensor" && index.sensorChannels === "legacy-unavailable" ? "channel unavailable (legacy)" : f.channel;
        return `<div data-tip="${escape((f.ids || [f.id]).join(", "))}" tabindex="0">${escape(titleCase(f.type))}${f.ids?.length > 1 ? ` ×${f.ids.length}` : ""}${channel ? ` · ${escape(channel)}` : ""} · ${escape(f.mode || "fixed")} · ${escape(f.state)}<br><span class="measurement">${degrees(f.heading)} / ${degrees(f.width)}</span>${f.effect ? ` · ${escape(f.effect)}` : ""}</div>`;
      }).join("");
      const sorties = (frame.patternInstances || []).filter(row => row.leadId === object.id || row.slots.some(s => s.shipId === object.id));
      const patternRows = sorties.map(row => {
        const gate = row.departureGate;
        const slots = row.leadId === object.id ? row.slots : row.slots.filter(s => s.shipId === object.id);
        return `<div><strong>${escape(row.title)}</strong> · ${escape(row.formation)}` +
          (gate && row.leadId === object.id ? `<br>${escape(titleCase(gate.status))} · ${gate.remaining.length}/${gate.total ?? gate.remaining.length} outstanding` +
            (gate.failure ? ` · ${escape(gate.failure.code || gate.failure)}` : "") : "") +
          slots.map(s => `<div${s.station?.arrivedAt != null || s.cue ? ` tabindex="0" data-tip="${escape([
            s.station?.arrivedAt != null && `Station at T+${s.station.arrivedAt.toFixed(1)} s`,
            s.cue && `Cue ${(frame.time - s.cue.observedAt).toFixed(1)} s old · active: ${s.cue.activeRows.join(", ")}`,
          ].filter(Boolean).join(" · "))}"` : ""}>${escape(s.member)} · ${escape(titleCase(s.status))}${s.reasons.length ? ` · ${escape(s.reasons.join(", "))}` : ""}</div>`).join("") +
          `</div>`;
      }).join("") + (frame.strikePlans || []).flatMap(plan => plan.slots.filter(s => s.shipId === object.id)
        .map(slot => `<div><strong>Strike ${escape(plan.id)}</strong> · ${escape(titleCase(slot.role))} · ${escape(titleCase(slot.status))}` +
          `<br>Assigned T+${slot.arriveAt.toFixed(1)} s${slot.transitionAt == null ? "" : ` · posture T+${slot.transitionAt.toFixed(1)} s`}</div>`)).join("");
      $("selection").innerHTML = `<h3>${escape(object.name || object.id)} · ${escape(object.side?.toUpperCase())}</h3>
        <p>${!object.inventory ? "Hardware not recorded" : active ? `${count} physical modules` :
          count ? "Destroyed / inert" : "Merged shell · no actor"} · layer ${object.layer ?? 0}</p>
        <div class="inventory" aria-label="Recorded module inventory">${inventory || (object.inventory ? "No recorded modules" : "Hardware not recorded")}</div>
        <p class="cargo">Cargo ${object.cargoCount || 0} / ${object.cargoCapacity || 0}</p>
        <p>${object.flight?.mode === "sequence" ? `Sequence leg ${(object.flightProgress?.index || 0) + 1}/${object.flight.legs.length} · ` : ""}${escape(titleCase(intent.mode))} · ${Math.hypot(object.vx, object.vy).toFixed(2)} km/s<br>${Number(object.acceleration || 0).toFixed(4)} km/s² available</p>
        ${intent.mode === "burn" ? `<p>Burn heading ${Number(intent.heading * 180 / Math.PI).toFixed(1)}° · ${escape(intent.power ?? 1)} power</p>` : ""}
        ${object.flightProgress?.status === "failed" ? `<p class="cargo">Flight stopped · ${escape(object.flightProgress.failure?.code || "goal failed")}</p>` : ""}
        ${object.extraction ? `<p>Capture: ${escape(object.extraction.status || object.extraction.bodyId || "working")} · excavation ${Number(object.extraction.excavation || 0).toFixed(0)} s · coupling ${Number(object.extraction.coupling || 0).toFixed(0)} s</p>` : ""}
        ${patternRows ? `<section class="replay-patterns" aria-label="Tactical patterns">${patternRows}</section>` : ""}
        ${facingRows ? `<details data-facing-details><summary>Hardware facings · heading / width</summary>${facingRows}</details>` : ""}
        <details data-forensic><summary>Hardware &amp; current orders</summary><pre>${escape(JSON.stringify({ inventory: object.inventory, flight: object.flight, flightProgress: object.flightProgress, systems: object.systems }, null, 2))}</pre></details>`;
      $("selection").querySelector("[data-forensic]").open = !!disclosed;
      const facingDetails = $("selection").querySelector("[data-facing-details]");
      if (facingDetails) facingDetails.open = !!facingDisclosed;
      for (const button of $("selection").querySelectorAll("[data-follow-cargo]")) {
        button.onclick = () => {
          followCargo = button.dataset.followCargo; follow = true;
          $("follow").setAttribute("aria-pressed", "true"); render();
        };
        if (button.dataset.followCargo === focusedCargo) button.focus({ preventScroll: true });
      }
    }
    function render() {
      if (!frame) return;
      resultCard();
      document.body.dataset.perspective = perspective;
      status(perspectiveLabel());
      const turn = replayTurn(index, frame);
      $("clock").textContent = `${time.toFixed(1)} / ${index.duration.toFixed(1)} s · turn ${turn ?? "unavailable"}`;
      $("score").textContent = `At ${frame.time.toFixed(1)} s · A ${frame.score?.a ?? "—"} : ${frame.score?.b ?? "—"} B`;
      $("epoch").textContent = perspectiveName() + (frame.approximate ? " · ≈ motion" : time !== frame.time ? " · recorded frame" : "");
      const event = pastEvents(index.events?.[perspective], time, index.startTime ?? 0).at(-1);
      $("eventLabel").textContent = event ? `${Number(event.time).toFixed(1)} s · ${eventDescription(event)}${prefs.forensic ? ` · ${event.type}` : ""}` : "";
      if (followCargo) {
        const carrier = cargoCarrier(frame.ships, followCargo);
        if (carrier) selected = carrier.id;
        else { followCargo = null; follow = false; $("follow").setAttribute("aria-pressed", "false"); }
      }
      if (follow) {
        const object = frame.ships.find(s => s.id === selected) || frame.bodies.find(b => b.id === selected) ||
          selectableObjects().find(o => o.id === selected);
        if (object) { layer = object.layer ?? 0; $("layer").value = layer; }
      }
      details(); availability(); timeline(); if (follow) focus(); draw();
    }
    function circle(object, radius, color, dashed = false, emissive = false) {
      const p = point(object); ctx.strokeStyle = color; ctx.setLineDash(dashed ? [3, 4] : []);
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(2, radius), 0, Math.PI * 2);
      if (emissive) ui.glowStroke(ctx); else ctx.stroke();
      ctx.setLineDash([]);
      return p;
    }
    function line(a, b, color, dashed = false, emissive = false) {
      const p = point(a), q = point(b);
      ctx.strokeStyle = color; ctx.setLineDash(dashed ? [3, 5] : []); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
      if (emissive) ui.glowStroke(ctx, ui.canvasStyle.primary); else ctx.stroke();
      ctx.setLineDash([]);
    }
    function draw() {
      ctx.clearRect(0, 0, size.width, size.height);
      if (!frame) return;
      ctx.font = ui.canvasStyle.labelFont; ctx.lineWidth = ui.canvasStyle.reference;
      const labels = [], occupied = [];
      function caption(text, x, y, font = ui.canvasStyle.labelFont) {
        ui.mapText(ctx, text, x, y, font);
        if (!frame.contacts?.length) return;
        ctx.font = font;
        occupied.push({ x: x - 6, y: y - 15, w: ctx.measureText(text).width + 12, h: 22 });
        ctx.font = ui.canvasStyle.labelFont;
      }
      function evidence(contact, p, text, markRadius, crossFix = false) {
        if (p.x < 0 || p.x > size.width || p.y < 0 || p.y > size.height) return;
        const radius = markRadius + 8;
        occupied.push({ x: p.x - radius, y: p.y - radius, w: radius * 2, h: radius * 2 });
        labels.push({ ...p, labelKey: contact.id, text, fit: true, evidence: true, crossFix, markRadius,
          priority: contact.kind === "bearing" ? 0 : 1, color: contact.stale ? "#b8849c" : "#ff83b0" });
      }
      if (layer === 0) for (const object of frame.bodies) {
        const p = point(object), projected = object.radius * camera.scale;
        const radius = ui.mapGlyphRadius(object, projected);
        const surfaceRadius = ui.mapGlyphKind(object) === "star" ? radius : Math.max(radius, projected || 0);
        ui.mapGlyph(ctx, object, p, radius, { surfaceRadius });
        const starting = publicSites(frame).some(site => site.bodyId === object.id);
        if (starting) ui.mapGlyph(ctx, { kind: "relic-fix" }, p, Math.max(12, radius + 4));
        const evidence = perspective !== "truth" && ui.relicMarkerKind(frame.relic, object.id);
        if (evidence) ui.mapGlyph(ctx, { kind: evidence }, p, Math.max(12, radius + 4));
        if (starting || selected === object.id || !object.id.includes("moon") || projected > 2) {
          ctx.fillStyle = "#91afbc";
          caption(`${object.name || object.id}${starting ? " / PUBLIC START t0" : ""}`, p.x + surfaceRadius + 6, p.y - 6);
        }
      }
      if (index.effectsVersion === 1) {
        for (const effect of effectsAt(index, perspective, time)) {
          if ((effect.layer ?? 0) !== layer || !Number.isFinite(effect.x) || !Number.isFinite(effect.y)) continue;
          if (effect.kind === "shot" && Number.isFinite(effect.targetX) && Number.isFinite(effect.targetY)) {
            // A fire receipt supplies an emitted aim ray, not authenticated
            // target damage or an inferred hidden collision.
            line(effect, { x: effect.targetX, y: effect.targetY }, "#f4cc90", true, true);
            circle(effect, 3, "#f4cc90");
          } else if (effect.kind === "blast") {
            circle(effect, Math.max(4, (effect.radius || 0) * camera.scale), "#f3a079");
          } else if (effect.kind === "shield" || effect.kind === "damage") {
            circle(effect, 10 + effect.age * 12, effect.kind === "shield" ? "#65d9ff" : "#ff6386", false, true);
          }
        }
      }
      if (perspective === "truth") {
        ctx.fillStyle = "#b482ff"; ui.mapText(ctx, "TRUTH · POST-MATCH", 14, size.height - 155);
      }
      for (const gate of index.gateways.filter(g => g.layer === layer)) {
        if (!Number.isFinite(gate.x) || !Number.isFinite(gate.y)) continue;
        ui.mapGlyph(ctx, gate, point(gate));
      }
      for (const object of frame.ships) {
        if ((object.layer ?? 0) !== layer) continue;
        const active = isActor(object), enemy = perspective === "truth" ? object.side === "b" : object.side && object.side !== perspective;
        const color = active ? enemy ? "#ff367d" : "#348aff" : "#6198ae";
        const trail = (past.get(`${perspective}:${object.id}`) || []).filter(p => p.time <= frame.time && p.layer === layer);
        for (let i = 1; i < trail.length; i++) if (!trail[i].boundary && trail[i].layer === trail[i - 1].layer &&
          !crossesGap(trail[i - 1].time, trail[i].time)) line(trail[i - 1], trail[i], color + "30");
        const p = circle(object, selected === object.id ? 9 : active ? 4 : 3, color, !active, active);
        if (facings) drawFacings(ctx, p, object, perspective, rotation(), index.sensorChannels);
        ctx.fillStyle = color;
        if (active || selected === object.id) caption(`${object.id}${object.cargoCount ? ` ◆${object.cargoCount}` : ""}${!active ? " ×" : ""}`, p.x + 10, p.y - 5);
        if (selected === object.id && active) {
          const velocityEnd = { x: object.x + object.vx * 60, y: object.y + object.vy * 60 };
          line(object, velocityEnd, color, true, true);
          const velocityPoint = point(velocityEnd);
          ctx.fillStyle = color; caption(`v ${Math.hypot(object.vx, object.vy).toFixed(1)} km/s`, velocityPoint.x + 5, velocityPoint.y + 12, ui.canvasStyle.numberFont);
          const intent = activeIntent(object);
          if (intent.mode === "burn") {
            const angle = intent.heading || 0, length = 55 / camera.scale;
            const burnEnd = { x: object.x + Math.cos(angle) * length, y: object.y + Math.sin(angle) * length };
            line(object, burnEnd, "#ffbd38", false, true);
            const burnPoint = point(burnEnd);
            ctx.fillStyle = "#f5dda0"; caption(`burn · ${Number(intent.power ?? 1).toFixed(2)} power`, burnPoint.x + 5, burnPoint.y - 7);
          }
        }
      }
      // Delivered contacts only. Never resolve a return to the truth ship list.
      for (const contact of frame.contacts || []) {
        const state = contact.estimate || contact.state || contact;
        if (contact.kind === "bearing" && Number.isFinite(contact.bearing) && (contact.layer ?? 0) === layer) {
          const own = frame.ships.find(s => s.id === contact.ownerId);
          const origin = Number.isFinite(contact.receiverX) ? { x: contact.receiverX, y: contact.receiverY } : own;
          if (!origin) continue;
          const length = 140 / camera.scale;
          const end = { x: origin.x + Math.cos(contact.bearing) * length, y: origin.y + Math.sin(contact.bearing) * length };
          line(origin, end, "#ff639b88", true);
          const degrees = (Math.round(contact.bearing * 180 / Math.PI) + 360) % 360;
          evidence(contact, point(end), `${degrees}° · No range · ${contact.id} · age ${(frame.time - (contact.deliveredAt ?? frame.time)).toFixed(1)} s`, 0);
          continue;
        }
        if ((state.layer ?? contact.layer ?? 0) !== layer || !Number.isFinite(state.x) || !Number.isFinite(state.y)) continue;
        const sigma = state.positionSigma ?? contact.positionSigma ?? contact.uncertainty?.position;
        const radius = Math.max(8, (sigma || 0) * camera.scale);
        const p = circle(state, radius, "#ff639b", true);
        const crossFix = contact.crossFix?.status === "localized" || contact.channel === "passive-cross-fix";
        const uncertainty = Number.isFinite(sigma) ? `±${Number(sigma.toPrecision(3))} km` : "uncertainty unknown";
        const epoch = Number(contact.epoch ?? contact.time ?? frame.time).toFixed(1);
        evidence(contact, p, `${contact.id || "Return"}${crossFix ? " · Cross-fix" : ""} · ${uncertainty} · ${contact.stale ? "stale · " : ""}${epoch} s`, Math.min(80, radius), crossFix);
      }
      if (layer === 0 && perspective !== "truth") {
        const relic = frame.relic || {};
        for (const ray of [...(relic.anchored?.bearings || []), ...(relic.mobile?.tracks || []).flatMap(t => t.bearings || [])]) {
          if (ray.receivedAt > frame.time || !Number.isFinite(ray.x)) continue;
          const length = Math.min(5e7, Math.max(size.width, size.height) / camera.scale);
          line(ray, { x: ray.x + Math.cos(ray.bearing) * length, y: ray.y + Math.sin(ray.bearing) * length }, "#a59cc51b", true);
        }
        for (const fix of [...(relic.anchored?.fixes || []), ...(relic.mobile?.tracks || []).map(t => t.fix).filter(Boolean), ...(relic.ownCargo || [])]) {
          if (!Number.isFinite(fix.x) || (fix.layer ?? 0) !== layer || (fix.epoch ?? 0) > frame.time) continue;
          const p = circle(fix, Math.max(6, (fix.positionSigma || 0) * camera.scale), "#b8a9d4", true);
          if (!fix.bodyId) ui.mapGlyph(ctx, { kind: "relic-fix" }, p);
          ctx.fillStyle = "#b8a9d4"; caption(`cargo evidence · epoch ${Number(fix.epoch ?? frame.time).toFixed(1)}`, p.x + 9, p.y + 14);
        }
      }
      if (perspective === "truth") for (const r of frame.relics || []) {
        if ((r.layer ?? 0) !== layer || !Number.isFinite(r.x) || r.kind === "extracted") continue;
        const p = circle(r, 7, "#d6bded", true);
        ctx.fillStyle = "#d6bded"; ui.mapText(ctx, `relic · ${r.kind}`, p.x + 9, p.y + 18);
      }
      if (perspective === "truth") {
        for (const pulse of frame.effects?.pulses || []) {
          if ((pulse.layer ?? 0) !== layer) continue;
          line({ x: pulse.originX, y: pulse.originY }, pulse, "#f4cc90", true);
          circle(pulse, 2, "#f4cc90");
        }
        if (layer === 0) for (const blast of frame.effects?.blasts || []) {
          if (!blast.pos) continue;
          circle({ x: blast.pos[0], y: blast.pos[1] }, Math.max(4, blast.radiusM * camera.scale), "#f3a079");
        }
      }
      const km = 100 / camera.scale;
      ctx.strokeStyle = "#456570"; ctx.beginPath(); ctx.moveTo(15, size.height - 175); ctx.lineTo(115, size.height - 175); ctx.stroke();
      const orientation = perspective === "truth" ? "neutral world orientation" : orientations.has(perspective) ? "own opening position ←" : "neutral · opening axis unavailable";
      ctx.fillStyle = "#7a98a1"; caption(`${km.toPrecision(3)} local km · layer ${layer} · ${orientation}`, 15, size.height - 182, ui.canvasStyle.numberFont);
      if (labels.length) {
        for (const o of [...selectableObjects(), ...index.gateways.filter(g => g.layer === layer)]) {
          const p = point(o), radius = o.body ? ui.mapGlyphRadius(o, o.radius * camera.scale) + 8 : 16;
          occupied.push({ x: p.x - radius, y: p.y - radius, w: radius * 2, h: radius * 2 });
        }
        for (const panel of [$("status"), $("outcome"), $("selection"), $("forensicPanel"), $("transport")]) {
          if (panel.hidden) continue;
          const r = panel.getBoundingClientRect();
          occupied.push({ x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 });
        }
        const placed = [];
        for (const l of labels.sort(ui.compareMapLabels)) {
          const r = ui.placeMapLabel(l, ctx.measureText(l.text).width + 8, size, occupied, []);
          if (!r) continue;
          occupied.push({ x: r.x - 6, y: r.y - 2, w: r.w + 12, h: r.h + 4 });
          ui.mapLabelLeader(ctx, { ...l, ...r, anchorX: l.x, anchorY: l.y });
          placed.push({ ...l, ...r });
        }
        for (const r of placed) {
          ctx.fillStyle = "#040b10f0"; ctx.fillRect(r.x - 2, r.y - 1, r.w + 4, r.h + 2);
          ctx.fillStyle = r.color; ui.mapText(ctx, r.text, r.x + 4, r.y + 11);
        }
      }
    }
    function resize() {
      size = { width: innerWidth, height: innerHeight };
      map.width = size.width * devicePixelRatio; map.height = size.height * devicePixelRatio;
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); draw();
    }
    function zoom(factor, p = { x: size.width / 2, y: size.height / 2 }) {
      const before = world(p); camera.scale = Math.max(1e-10, Math.min(10, camera.scale * factor));
      const after = world(p); camera.x += before.x - after.x; camera.y += before.y - after.y; draw();
    }
    map.onwheel = event => { event.preventDefault(); zoom(ui.wheelFactor(event), { x: event.clientX, y: event.clientY }); };
    map.onpointerdown = event => {
      drag = { x: event.clientX, y: event.clientY, camera: { ...camera }, moved: false };
      map.setPointerCapture(event.pointerId);
    };
    map.onpointermove = event => {
      if (!drag) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 5) drag.moved = true;
      if (drag.moved) {
        const d = rotate({ x: dx / camera.scale, y: -dy / camera.scale }, true);
        camera.x = drag.camera.x - d.x; camera.y = drag.camera.y - d.y;
        follow = false; followCargo = null; $("follow").setAttribute("aria-pressed", "false"); draw();
      }
    };
    map.onpointerup = event => {
      if (!drag) return;
      if (!drag.moved) {
        const hits = selectableObjects().map(o => ({ o, d: Math.hypot(point(o).x - event.clientX, point(o).y - event.clientY) })).sort((a, b) => a.d - b.d);
        const nearby = hits.find(h => !h.o.body && !h.o.relicObject && !h.o.evidenceObject && h.d < 10) || hits[0];
        followCargo = null;
        selected = nearby?.d < 24 ? nearby.o.id : null; render();
      }
      drag = null;
    };
    map.onpointercancel = () => { drag = null; };
    $("archive").onclick = history; $("closeArchive").onclick = () => $("archiveDialog").close();
    $("unfinished").onchange = () => { $("archiveDialog").close(); history(); };
    $("help").onclick = () => $("helpDialog").showModal(); $("closeHelp").onclick = () => $("helpDialog").close();
    $("fit").onclick = fit; $("focus").onclick = focus;
    $("outcomeToggle").onclick = async () => {
      if (!frame && returnTime !== null) return seek(returnTime);
      if (!atEnd()) {
        play(false); returnTime = time; terminalCollapsed = false;
        await seek(index.duration);
      } else {
        terminalCollapsed = !terminalCollapsed; resultCard();
      }
      if (!resultCollapsed()) protectMap();
    };
    $("backToTime").onclick = () => {
      if (returnTime === null) return;
      play(false); $("outcomeToggle").focus(); seek(returnTime);
    };
    $("forensic").onclick = () => {
      prefs.setForensic(!prefs.forensic); disclosure(); rawSignature = "";
      timeline(); render(); if (prefs.forensic) protectMap();
    };
    $("facings").onclick = () => {
      facings = !facings; $("facings").setAttribute("aria-pressed", String(facings)); draw();
    };
    $("forensicPanel").addEventListener("toggle", protectMap, true);
    $("follow").onclick = () => {
      if (!selected) return status("Select a vessel or public body before following.");
      followCargo = null; follow = !follow; $("follow").setAttribute("aria-pressed", String(follow)); if (follow) focus();
    };
    $("play").onclick = () => play(!playing);
    $("scrub").oninput = () => { play(false); seek(Number($("scrub").value)); };
    function decision(direction) {
      if (!index) return;
      const decisions = index.decisions || index.decisionTimes || [];
      play(false); seek(direction > 0 ? decisions.find(t => t > time + 1e-7) ?? index.duration :
        decisions.findLast(t => t < time - 1e-7) ?? 0);
    }
    function pastEvent(direction) {
      if (!index) return;
      const event = reachedEvent(index.events?.[perspective], time, reachedTimes.get(perspective) ?? time, direction, index.startTime ?? 0);
      if (event) { play(false); seek(event.time); }
    }
    $("previous").onclick = () => decision(-1); $("next").onclick = () => decision(1);
    $("event").onclick = async () => {
      if (!index) return;
      const value = $("eventKind").value, filter = value === "relic-extracted|score" ? value + "|simulated-time-limit" : value;
      const event = nextEvent(index.events[perspective].filter(e => !filter || new RegExp(filter).test(e.type)), time); play(false);
      if (event) {
        const serial = loadSerial, side = perspective, requestedTime = time;
        try {
          const kind = { "combat-fire": "shot", "combat-shield": "shield", "combat-damage": "damage", "combat-blast": "blast" }[event.type];
          const effect = index.effectsVersion === 1 && kind ?
            index.effects?.[side]?.find(e => e.kind === kind && e.time === event.time) : null;
          let actual;
          if (!effect) {
            // Non-effect state changes still seek an actual hardware/topology
            // sample. A timed flash instead seeks its own visibility epoch.
            const n = Math.max(0, index.chunks.findLastIndex(c => c.start <= event.time));
            const samples = await page(n);
            actual = samples.find(f => f.time >= event.time - 1e-8);
            if (!actual && n + 1 < index.chunks.length) actual = (await page(n + 1)).find(f => f.time >= event.time - 1e-8);
          }
          if (serial !== loadSerial || side !== perspective || requestedTime !== time) return;
          await seek(effect ? effect.visibleAt ?? effect.time : actual?.time ?? index.duration);
          const subject = frame.ships.find(s => s.id === (event.targetId || event.shipId));
          if (subject) {
            selected = subject.id; followCargo = null; layer = subject.layer ?? 0;
            $("layer").value = layer; render(); focus();
          }
          $("eventLabel").textContent = `${event.time.toFixed(1)} s · ${eventDescription(event)}${prefs.forensic ? ` · ${event.type}` : ""}${actual && actual.time > event.time + 1e-8 ? ` · actual sample ${actual.time.toFixed(1)} s` : ""}`;
        } catch (error) { if (error.name !== "AbortError") status(error.message, true); }
      } else status(`${perspectiveLabel()} · No later known/public key events.`);
    };
    $("perspective").onchange = async () => {
      perspective = $("perspective").value; selected = null; followCargo = null; follow = false;
      document.body.dataset.perspective = perspective;
      tickCursor = -1; timeline(); clearFrame();
      $("follow").setAttribute("aria-pressed", "false"); pages.clear(); past.clear(); play(false);
      await seek(time); fit();
    };
    $("layer").onchange = () => {
      layer = Number($("layer").value); selected = null; followCargo = null; follow = false;
      $("follow").setAttribute("aria-pressed", "false"); render(); fit();
    };
    document.addEventListener("keydown", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest("input,select,textarea,[contenteditable=true],[role=combobox]") || document.querySelector("dialog[open]")) return;
      const key = event.key.toLowerCase();
      if (event.target.closest("button") && [" ", "enter"].includes(key)) return;
      if (key === " ") play(!playing);
      else if (key === "[") decision(-1);
      else if (key === "]") decision(1);
      else if (key === "e") $("event").click();
      else if (key === "d") $("forensic").click();
      else if (key === "v") $("facings").click();
      else if (key === ",") pastEvent(-1);
      else if (key === ".") pastEvent(1);
      else if (key === "home" || key === "end") { play(false); seek(key === "end" ? index?.duration ?? 0 : index?.startTime ?? 0); }
      else if (key === "f") fit();
      else if (key === "c") focus();
      else if (key === "escape") { selected = null; followCargo = null; follow = false; $("follow").setAttribute("aria-pressed", "false"); render(); }
      else if (["0", "1", "2"].includes(key) && index?.layers[Number(key)]) { $("layer").value = key; $("layer").dispatchEvent(new Event("change")); }
      else if (key === "+" || key === "=") zoom(1.4);
      else if (key === "-") zoom(1 / 1.4);
      else if (key.startsWith("arrow")) {
        follow = false; followCargo = null; $("follow").setAttribute("aria-pressed", "false");
        const d = rotate({ x: (key === "arrowright" ? 80 : key === "arrowleft" ? -80 : 0) / camera.scale,
          y: (key === "arrowup" ? 80 : key === "arrowdown" ? -80 : 0) / camera.scale }, true);
        camera.x += d.x; camera.y += d.y; draw();
      } else return;
      event.preventDefault();
    });
    function tick(now) {
      if (playing && !loading && index) {
        const speed = Number($("speed").value), rate = speed;
        const next = time + Math.min(0.1, (now - lastTick) / 1000) * rate;
        seek(next); if (next >= index.duration) play(false);
      }
      lastTick = now; requestAnimationFrame(tick);
    }
    motion.addEventListener("change", () => {
      reducedMotion = motion.matches; document.body.dataset.reducedMotion = String(reducedMotion);
      if (index) seek(time);
    });
    addEventListener("resize", () => { resize(); timeline(); }); resize(); ui.fontsReady(draw); requestAnimationFrame(tick);
    // Small, read-only inspection surface for local browser acceptance tests.
    ui.enhanceSelects(document);
    root.replayState = () => ({ matchId, time, frame, index, effects: effectsAt(index, perspective, time), perspective, rotation: rotation(), layer, playing, selected, following: follow, followCargo, reducedMotion, facings, collapsed: resultCollapsed(), forensic: prefs.forensic, camera: { ...camera } });
    const query = new URLSearchParams(location.search);
    if (query.get("id")) load(query.get("id"));
    else {
      try {
        const data = await request("");
        if (data.matches[0]) load(data.matches[0].id); else history();
      } catch (error) { status(error.message, true); }
    }
  }
  return { compatible, interpolate, nextEvent, activeIntent, cargoCarrier, seekTime, replayTurn, eventNames, eventName, eventKind, eventDescription, pastEvents, reachedEvent, eventTicks, outcomeData, preferences, publicSites, terminalLabel, effectsAt, visibleFacings, drawFacings, start };
});
