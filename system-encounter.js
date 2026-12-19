"use strict";

window.CbeamsEncounterEditor = function ({ subjects, currentKey, forecast, stage, squadrons, contactAgeText, humanContactName }) {
  const UI = window.TacticalUI, E = window.CbeamsEncounter, law = window.SpectralLaw;
  const $ = id => document.getElementById(id), esc = UI.escape, finite = Number.isFinite;
  const panel = $("encounter"), map = $("encMap"), ctx = map.getContext("2d"), scrub = $("encTime");
  const fields = [...panel.querySelectorAll("[data-slot]")], status = $("encStatus");
  const fmt = (n, places = 2) => finite(n) ? String(+n.toFixed(places)) : "—";
  const seconds = n => finite(n) ? `${fmt(n)}s` : "—";
  const owner = t => t.ownerId ?? t.receiverId;
  const staleMessage = "Orders or evidence changed. Reopen Coordinate to plan from the latest picture.";
  const peak = ship => ship.modules.drive * law.ACTIVITY.driveWarm;
  const center = { x: map.width / 2, y: map.height / 2 };
  const trackHelp = $("encHelp").dataset.tip;
  let review, lastIntent, drag, frame;

  function action(target) {
    const { reasons, observation } = subjects(target);
    const body = target.kind === "body";
    if (body && !E.bodyReference(observation, target.id)) reasons.push("Choose a public planet or moon.");
    if (!body && (!owner(target) || !E.freshTrack(target, observation.time)))
      reasons.push("Choose a fresh ranged track with a velocity estimate.");
    const hint = reasons.join(" ") || (body ?
      "Arrange timed approaches around this moving body, via gateways if needed. Replaces flights only, without ordering capture." :
      "Arrange groups around this track. Compare arrival times, drive brightness and coasting.");
    return { id: "coordinate-encounter", label: body ? "Coordinate arrivals…" : "Coordinate encounter…", glyph: "formation", key: body ? "G" : "C",
      hint, summary: hint, disabled: !!reasons.length, run: () => open(target) };
  }
  function isCurrent() {
    if (!review) return false;
    if (review.stale) return false;
    if (review.key === currentKey()) return true;
    review.request?.abort();
    review.stale = true;
    controls(staleMessage);
    return false;
  }
  const active = () => review.groups.find(g => g.shipIds.includes(review.hull));
  const groups = () => review.groups.filter(g => g.shipIds.length);
  const chosen = () => review.options[review.index];
  const after = () => chosen()?.after ?? ($("encAfter").valueAsNumber || 0);
  const arrival = () => after() + active().offsetSeconds;
  const intent = () => ({
    ...(review.body ? { bodyId: review.body.id } : { contactId: review.target.id, ownerId: owner(review.target) }),
    after: $("encAfter").valueAsNumber,
    minCoast: $("encCoast").valueAsNumber, timeLocked: $("encLock").checked,
    ...($("encPeak").value !== "" && { maxPeak: $("encPeak").valueAsNumber }), groups: groups(),
  });
  function open(target) {
    const data = subjects(target), key = currentKey();
    if (!key || data.reasons.length) return;
    const { observation: o, ships } = data;
    const reference = target.kind === "body" ? E.bodyReference(o, target.id) : null;
    const body = reference?.body, at = reference?.at ?? (time => E.project(target, time)), ref = at(o.time);
    if (!ref) return;
    const scope = JSON.stringify([o.matchId, o.side, target.kind, owner(target), target.id, target.layer ?? 0, ships.map(s => s.id).sort()]);
    const saved = lastIntent?.scope === scope ? lastIntent : null;
    const squads = [...squadrons().values()], ids = new Map();
    const distance = body ? Math.ceil(body.radius + Math.max(body.radius, 1500)) : 200;
    const slots = ships.map((ship, i) => {
      const theta = 2 * Math.PI * i / ships.length + (body && !ships[0].layer ?
        Math.atan2(ships[0].y - ref.y, ships[0].x - ref.x) : 0);
      return { shipIds: [], x: Math.round(distance * Math.cos(theta)), y: Math.round(distance * Math.sin(theta)),
        vx: 0, vy: 0, spacingKm: 20, offsetSeconds: 0 };
    });
    let estimate = 60;
    for (const ship of ships) {
      const squad = squads.find(s => s.members.some(m => m.shipId === ship.id)) || ship;
      if (!ids.has(squad)) ids.set(squad, ids.size);
      slots[ids.get(squad)].shipIds.push(ship.id);
      const a = ship.acceleration || .01, d = Math.hypot(ship.x - ref.x, ship.y - ref.y);
      estimate = Math.max(estimate, 3 * Math.sqrt((d + distance) / a) + 3 * Math.hypot(ship.vx - ref.vx, ship.vy - ref.vy) / a);
      if (body) estimate = Math.max(estimate, ship.layer ? 10800 : d / o.rules.maxSpeed + 2 * o.rules.maxSpeed / a);
    }
    if (saved) slots.splice(0, slots.length, ...structuredClone(saved.groups));
    const now = o.time, remaining = saved ? Math.round((saved.at - now) * 20) / 20 : Math.min(86400, 10 * Math.ceil(estimate / 10));
    review = { ...data, target, body, at, key, scope, now, groups: slots, hull: ships[0].id, options: [], index: 0 };
    const receiver = o.own.find(s => s.id === owner(target));
    $("encSource").textContent = body ? `${body.name} · ${body.kind} · L0 · moving frame` +
      (ships.some(s => s.layer) ? " · via gateways" : "") :
      `${humanContactName(target.id)} · ${receiver?.name || owner(target)} · L${target.layer ?? 0} · age ${contactAgeText(o, target)} · constant velocity`;
    $("encHelp").dataset.tip = body ?
      "Drag a group or its velocity handle. X and Y are map-axis offsets from the moving center at each arrival. Match velocity does not establish orbit. Paths show L0 only; drive lanes include transit. Flights coast after arrival." : trackHelp;
    $("encOverview").textContent = body ? "L0 paths" : "Full paths";
    $("encDrift").textContent = "";
    if (saved) {
      const was = body ? ref : E.project(saved.target, now);
      $("encDrift").textContent = remaining <= 0 ? "Previous time passed · choose a new time" :
        body ? "Prior design · recheck flights" :
          `Prior design · track shift ${fmt(Math.hypot(was.x - ref.x, was.y - ref.y))} km · recheck flights`;
    }
    $("encAfter").value = remaining > 0 ? remaining : "";
    $("encCoast").value = saved?.minCoast ?? 0;
    $("encPeak").value = saved?.maxPeak ?? "";
    $("encLock").checked = !!saved?.timeLocked;
    $("encScope").textContent = `${ships.length} selected · replace flights only · ` +
      (body ? "coast after arrival · no orbit or capture order" : "captain authority unchanged");
    $("encShips").innerHTML = ships.map((ship, i) =>
      `<div class="enc-hull"><button data-hull="${i}" data-tip="${esc(ship.name)} · edit group">${esc(ship.name)}</button>` +
      `<select data-native data-member="${i}" aria-label="${esc(ship.name)} encounter group">${slots.map((g, j) =>
        `<option value="${j}"${g.shipIds.includes(ship.id) ? " selected" : ""}>Group ${j + 1}</option>`).join("")}</select>` +
      `<span>${fmt(ship.acceleration, 3)}</span><span>${fmt(peak(ship))}</span></div>`).join("");
    panel.showModal();
    reset();
    select(review.hull);
    fit(false);
    map.focus();
  }
  function select(id) {
    review.hull = id;
    const group = active();
    $("encGroupTitle").textContent = `Group ${review.groups.indexOf(group) + 1} · ${review.ships.find(s => s.id === id).name}`;
    const hulls = review.ships.length, count = groups().length;
    $("encGroupCount").textContent = `${group.shipIds.length} of ${hulls} hull${hulls === 1 ? "" : "s"} · ${count} group${count === 1 ? "" : "s"}`;
    for (const field of fields) field.value = group[field.dataset.slot] ?? "";
    for (const b of panel.querySelectorAll("[data-hull]"))
      b.setAttribute("aria-pressed", String(review.ships[b.dataset.hull].id === id));
    scrub.value = arrival();
    if (chosen()) showResult();
    plot();
  }
  function controls(message) {
    if (review.stale) message = staleMessage;
    status.textContent = message || "";
    const busy = review.request || review.stale || drag;
    const blocked = busy ? [message || "Finish the edit first."] : [];
    UI.controlAvailability($("encSolve"), blocked);
    UI.controlAvailability($("encOverview"), chosen()?.rows.some(r => r.path) ? [] : ["Find flights to see paths."]);
    const reasons = busy || chosen()?.ok ? blocked : [message || "Choose a verified flight option first."];
    for (const id of ["encStage", "encBrief"]) UI.controlAvailability($(id), reasons);
  }
  function reset(message) {
    review.request?.abort();
    review.request = null;
    review.options = [];
    review.index = 0;
    $("encOptions").replaceChildren();
    $("encLanes").replaceChildren();
    clock();
    controls(message);
    plot();
  }
  function clock() {
    scrub.max = Math.max(.05, ...groups().map(g => after() + g.offsetSeconds));
    scrub.value = arrival();
  }
  function edit() {
    if (!isCurrent()) return;
    for (const field of fields) active()[field.dataset.slot] = finite(field.valueAsNumber) ? field.valueAsNumber : null;
    reset();
  }
  function choose(index) {
    review.index = index;
    const option = chosen();
    for (const b of $("encOptions").children) b.setAttribute("aria-pressed", String(+b.dataset.option === index));
    clock();
    const percent = dt => 100 * dt / +scrub.max;
    $("encLanes").innerHTML = option.rows.map(row => {
      const i = review.ships.findIndex(s => s.id === row.shipId), ship = review.ships[i];
      const detail = `Arrival +${seconds(row.at - review.now)} · miss ${fmt(row.positionError, 3)} km / ${fmt(row.velocityError, 4)} km/s`;
      const bars = row.segments.filter(s => s.brightness > 0).map(s =>
        `<i style="left:${percent(s.from - review.now)}%;width:${percent(s.through - s.from)}%;height:${Math.max(2, 17 * s.brightness / peak(ship))}px"></i>`).join("");
      return `<button class="enc-lane" data-hull="${i}" aria-pressed="${review.hull === ship.id}" data-tip="${esc(detail)}">` +
        `<span data-miss="${!!row.issue}">${row.issue ? "! " : ""}${esc(ship.name)}</span>` +
        `<span class="enc-strip">${bars}<b style="left:${percent(row.at - review.now)}%"></b><em></em></span>` +
        `<span>${seconds(row.powered)}</span><span>${fmt(row.peak)}</span><span>${seconds(row.coast)}</span><span>${fmt(row.deltaV)}</span></button>`;
    }).join("");
    showResult();
    plot();
  }
  function showResult() {
    const option = chosen(), misses = option.rows.filter(r => r.issue);
    if (!misses.length) return controls(option.issue);
    const row = misses.find(r => r.shipId === review.hull) || misses[0];
    const ship = review.ships.find(s => s.id === row.shipId);
    const cause = finite(row.positionError) && row.issue.includes("misses") ?
      `${fmt(row.positionError)} km / ${fmt(row.velocityError, 3)} km/s off. Try more time or revise the limits.` : row.issue;
    controls(`${misses.length} of ${review.ships.length} missed · ${ship.name}: ${cause}`);
  }
  function renderOptions() {
    $("encOptions").innerHTML = review.options.map((o, i) =>
      `<button class="enc-option" data-option="${i}"><span>${esc(o.name)}</span><span>${seconds(o.after)}</span>` +
      `<span>${fmt(o.peak)}</span><span>${seconds(o.coast)}</span><span data-miss="${!o.ok}">${o.ok ? "Fits" : "Miss"}</span></button>`).join("");
  }
  async function solve() {
    if (!isCurrent() || drag || review.request) return;
    for (const input of panel.querySelectorAll("input[type=number]")) if (!input.reportValidity()) return;
    const request = new AbortController(), { signal } = request;
    reset();
    review.request = request;
    controls("Checking flight paths…");
    try {
      const { options } = await E.solve({ observation: review.observation, intent: structuredClone(intent()), forecast, signal });
      if (signal.aborted || !isCurrent()) return;
      review.request = null;
      review.options = options;
      renderOptions();
      choose(0);
    } catch (error) {
      if (!signal.aborted && isCurrent()) reset(error.message);
    }
  }
  function commit(brief) {
    if (!isCurrent() || !chosen()?.ok || drag) return;
    const { scope, target, now } = review;
    const { x, y, vx, vy, epoch, stateEpoch } = target;
    const saved = { ...intent(), groups: structuredClone(review.groups), scope,
      target: { x, y, vx, vy, epoch, stateEpoch }, at: now + chosen().after };
    try {
      stage(chosen().flights, close, brief);
      lastIntent = saved;
    } catch (error) {
      if (review) controls(error.message);
      else throw error;
    }
  }
  function close() {
    review?.request?.abort();
    cancelAnimationFrame(frame);
    review = drag = null;
    panel.close();
  }

  function relative(p) {
    const ref = review.at(p.time);
    return { x: p.x - ref.x, y: p.y - ref.y };
  }
  function fit(full) {
    let radius = Math.max(50, review.body?.radius || 0);
    const include = p => { radius = Math.max(radius, Math.abs(p.x) / 2, Math.abs(p.y)); };
    for (const g of groups()) g.shipIds.forEach((_, i) => include(E.slot(g, i)));
    if (full) for (const row of chosen()?.rows || []) for (const p of row.path?.points || [])
      if ((!review.body || !p.layer) && p.time <= row.at) include(relative(p));
    review.scale = 192 / Math.min(radius, 1e10);
    review.vector = Math.min(8, 85 / Math.max(1, ...groups().map(g => Math.hypot(g.vx, g.vy))));
    plot();
  }
  const screen = p => ({ x: center.x + p.x * review.scale, y: center.y - p.y * review.scale });
  function handles(g) {
    const p = screen(g);
    const speed = Math.hypot(g.vx, g.vy), px = Math.max(36, speed * review.vector);
    return { p, v: { x: p.x + (speed ? px * g.vx / speed : 36), y: p.y - (speed ? px * g.vy / speed : 0) } };
  }
  function ring(p, r, color, fill) {
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = color; ctx.stroke();
  }
  function line(a, b, color) {
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = color; ctx.stroke();
  }
  function plot() {
    if (!review || !review.scale) return;
    const dt = +scrub.value, at = review.now + dt, ref = review.at(at), body = review.body;
    const { width, height } = map, { scale } = review;
    ctx.clearRect(0, 0, width, height);
    ctx.font = '14px "IBM Plex Mono", monospace';
    ctx.textAlign = "center";
    const step = 10 ** Math.floor(Math.log10(180 / scale));
    const unit = step * (step * scale < 40 ? 5 : step * scale < 80 ? 2 : 1);
    for (let k = -Math.floor(center.x / (unit * scale)); k <= center.x / (unit * scale); k++) {
      const x = center.x + k * unit * scale, y = center.y + k * unit * scale;
      line({ x, y: 0 }, { x, y: height }, k ? "#0a202c" : "#184359");
      line({ x: 0, y }, { x: width, y }, k ? "#0a202c" : "#184359");
    }
    ctx.setLineDash([5, 6]);
    if (ref?.sigma > 0 && ref.sigma * scale < width) ring(center, ref.sigma * scale, "#b482ff");
    ctx.setLineDash([]);
    if (body) {
      const radius = body.radius * scale;
      ring(center, radius, "#729dcc", "#132d47");
      line({ x: center.x - 5, y: center.y }, { x: center.x + 5, y: center.y }, "#9dc7eb");
      line({ x: center.x, y: center.y - 5 }, { x: center.x, y: center.y + 5 }, "#9dc7eb");
      ctx.fillStyle = "#b6daf9";
      if (radius >= 6) ctx.fillText(body.name, center.x, center.y + (radius > 48 ? 24 : radius + 20));
    } else {
      ring(center, 7, "#ff639b", "#661837");
      ctx.fillStyle = "#ff95bc"; ctx.fillText("TRACK", center.x, center.y + 26);
    }
    for (const row of chosen()?.rows || []) {
      const selected = active().shipIds.includes(row.shipId);
      let previous;
      for (const p of row.path?.points || []) {
        if (p.time > row.at) break;
        if (body && p.layer) { previous = null; continue; }
        const q = screen(relative(p));
        if (previous && previous.segment === p.segment) line(previous, q, selected ? "#48acff" : "#3565ae");
        q.segment = p.segment;
        previous = q;
      }
      const point = UI.timeProjection.pointAt(row.path, at);
      if (point && (!body || !point.layer) && at <= row.at) ring(screen(relative(point)), 4, "#77bbff", "#348aff");
      if (finite(row.x)) {
        const q = screen(row);
        ctx.strokeStyle = row.issue ? "#ffbd38" : "#53ffa8";
        ctx.strokeRect(q.x - 6, q.y - 6, 12, 12);
      }
    }
    const selectedGroup = active(), visible = groups();
    for (const g of visible.sort((a, b) => +(a === selectedGroup) - +(b === selectedGroup))) {
      const { p, v } = handles(g), selected = g === selectedGroup, color = selected ? "#00e5ff" : "#8cc6d7";
      if (g.shipIds.length > 1) g.shipIds.forEach((_, i) => ring(screen(E.slot(g, i)), 3, color));
      if (selected || visible.length < 9) {
        const tip = { x: p.x + g.vx * review.vector, y: p.y - g.vy * review.vector };
        line(p, tip, color);
        ctx.setLineDash([2, 4]); line(tip, v, color); ctx.setLineDash([]);
        ring(v, 6, color, "#06131c");
      }
      ring(p, 14, color, selected ? "#003548" : "#06131c");
      const fits = chosen()?.rows.filter(r => g.shipIds.includes(r.shipId) && finite(r.x) &&
        Math.hypot(r.x - g.x, r.y - g.y) * scale < 14);
      if (fits?.length) {
        ctx.strokeStyle = fits.some(r => r.issue) ? "#ffbd38" : "#53ffa8";
        ctx.strokeRect(p.x - 16, p.y - 16, 32, 32);
      }
      ctx.fillStyle = color;
      ctx.fillText(review.groups.indexOf(g) + 1, p.x, p.y + 5);
      if (selected || visible.length < 9) {
        const labelY = p.y + (v.y < p.y ? 31 : -23);
        ctx.fillText(`+${seconds(after() + g.offsetSeconds)}`, p.x, labelY);
        if (selected) ctx.fillText(`${fmt(Math.hypot(g.vx, g.vy))} km/s`,
          Math.max(52, Math.min(width - 52, v.x)), v.y + (v.y < p.y ? -16 : 23));
      }
    }
    ctx.textAlign = "left";
    ctx.fillStyle = "#8cc6d7";
    ctx.fillText("○ Requested slot   ◦ Velocity handle", 16, 25);
    const selectedRow = chosen()?.rows.find(r => r.shipId === review.hull);
    if (selectedRow && finite(selectedRow.positionError)) {
      ctx.fillStyle = selectedRow.issue ? "#ffbd38" : "#53ffa8";
      ctx.fillText(`□ Arrival error ${fmt(selectedRow.positionError, 3)} km / ${fmt(selectedRow.velocityError, 4)} km/s`, 16, 47);
    }
    $("encClock").textContent = `+${seconds(dt)} / ${seconds(+scrub.max)}`;
    if (body) {
      const slot = E.slot(selectedGroup, selectedGroup.shipIds.indexOf(review.hull));
      const altitude = Math.hypot(slot.x, slot.y) - body.radius;
      const layer = UI.timeProjection.pointAt(selectedRow?.path, at)?.layer;
      $("encSigma").textContent = (layer ? `In transit · L${layer} · ` : "") +
        `Slot altitude ${fmt(altitude)} km · ${altitude <= 0 ? "inside surface" : `radius ${fmt(body.radius)} km`}`;
    } else $("encSigma").textContent = `Track σ ${fmt(ref?.sigma)} km${ref?.sigma * scale > center.y ? " · off scale" : ""}`;
    $("encScale").textContent = `${fmt(unit)} km / grid · vectors ${fmt(review.vector / scale)}s`;
    for (const marker of $("encLanes").querySelectorAll("em")) marker.style.left = `${100 * dt / +scrub.max}%`;
    bands(at);
  }
  function bands(at) {
    const ship = review.ships.find(s => s.id === review.hull), draft = review.drafts.get(ship.id);
    const row = chosen()?.rows.find(r => r.shipId === ship.id);
    const burn = row?.segments.find(s => s.from <= at && s.through > at);
    const cold = UI.plannedBandAmplitudes(ship.inventory).amplitudes;
    const levels = { ...cold }, a = law.ACTIVITY;
    for (const m of ship.inventory) if (m.hp > 0) {
      const task = window.CbeamsPlayCommands.moduleSettings(ship, m, draft);
      if (task.schedule?.duty === 0) continue;
      if (m.type === "sensor" && task.active && task.mode !== "off") levels.sensor += a.activeSensor;
      if (m.type === "shield" && task.enabled) levels.shield += a.shieldRaised;
      if (m.type === "laser" && task.enabled) levels.laser += a.laserEnabled;
      if (m.type === "deceiver" && ["fixed", "track"].includes(task.mode) && task.effect !== "none")
        levels.deceiver += a.deceiverTasked + (task.effect === "jam" ? a.jam : 0);
    }
    levels.drive = burn ? cold.drive + burn.brightness : row?.at === at && finite(row.peak) ? cold.drive : null;
    $("encBands").innerHTML = `<strong>Cold → active</strong>` + Object.keys(cold).filter(k => cold[k]).map(k =>
      `<span>${k} <b>${fmt(cold[k])} → ${fmt(levels[k])}</b></span>`).join("");
  }

  function pointer(e) {
    const r = map.getBoundingClientRect();
    return { x: (e.clientX - r.left) * map.width / r.width, y: (e.clientY - r.top) * map.height / r.height };
  }
  map.onpointerdown = e => {
    if (e.button || drag || !isCurrent()) return;
    const q = pointer(e);
    const visible = groups();
    const hits = visible.flatMap(g => Object.entries(handles(g)).filter(([kind]) =>
      kind === "p" || visible.length < 9 || g === active()).map(([kind, p]) =>
      ({ g, kind, distance: Math.hypot(q.x - p.x, q.y - p.y) })));
    const hit = hits.sort((a, b) => a.distance - b.distance)[0];
    if (hit.distance > 17) return;
    select(hit.g.shipIds[0]);
    drag = { ...hit, q, id: e.pointerId, original: { ...hit.g } };
    map.setPointerCapture(e.pointerId);
  };
  function move(q) {
    const { g, original, kind } = drag, velocity = kind === "v";
    const factor = velocity ? review.vector : review.scale;
    if (!drag.moved && Math.hypot(q.x - drag.q.x, q.y - drag.q.y) < 2) return;
    if (!drag.moved) {
      drag.moved = true;
      drag.options = review.options;
      drag.index = review.index;
      reset();
    }
    const x = velocity ? "vx" : "x", y = velocity ? "vy" : "y";
    const origin = velocity ? screen(original) : drag.q;
    g[x] = +((velocity ? 0 : original.x) + (q.x - origin.x) / factor).toFixed(3);
    g[y] = +((velocity ? 0 : original.y) + (origin.y - q.y) / factor).toFixed(3);
    select(review.hull);
  }
  map.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (drag) move(pointer(e)); });
  };
  function finish(e, cancel) {
    if (!drag || e && e.pointerId !== drag.id) return;
    cancelAnimationFrame(frame);
    if (cancel) Object.assign(drag.g, drag.original);
    else move(pointer(e));
    const { moved, id, options, index } = drag;
    drag = null;
    if (map.hasPointerCapture(id)) map.releasePointerCapture(id);
    if (moved) {
      select(review.hull);
      if (cancel && options.length) {
        review.options = options;
        renderOptions();
        choose(index);
      } else controls();
    }
  }
  map.onpointerup = e => finish(e, false);
  map.onpointercancel = map.onlostpointercapture = e => finish(e, true);
  map.onkeydown = e => {
    if (drag || !e.key.startsWith("Arrow") || !isCurrent()) return;
    e.preventDefault();
    const axis = ["ArrowUp", "ArrowDown"].includes(e.key) ? "y" : "x";
    const key = (e.shiftKey ? "v" : "") + axis;
    active()[key] += ["ArrowUp", "ArrowRight"].includes(e.key) ? 1 : -1;
    reset(); select(review.hull);
  };
  panel.addEventListener("cancel", e => { e.preventDefault(); if (drag) finish(null, true); else close(); });
  panel.addEventListener("keydown", e => e.stopPropagation());
  panel.oninput = e => { if (e.target.matches("input:not([type=range])")) edit(); };
  $("encShips").onchange = e => {
    if (!e.target.matches("select") || !isCurrent()) return;
    const id = review.ships[e.target.dataset.member].id;
    for (const g of review.groups) g.shipIds = g.shipIds.filter(s => s !== id);
    review.groups[+e.target.value].shipIds.push(id);
    review.hull = id;
    reset(); select(id); fit(false);
  };
  panel.onclick = e => {
    const b = e.target.closest("button");
    if (!b || !review || b.getAttribute("aria-disabled") === "true") return;
    if (b.dataset.hull !== undefined) select(review.ships[b.dataset.hull].id);
    if (b.dataset.option !== undefined) choose(+b.dataset.option);
  };
  $("encClose").innerHTML = UI.icon("close");
  $("encCancel").onclick = $("encClose").onclick = close;
  $("encMatch").onclick = () => { active().vx = active().vy = 0; reset(); select(review.hull); };
  $("encFit").onclick = () => fit(false);
  $("encOverview").onclick = () => { if (chosen()?.rows.some(r => r.path)) fit(true); };
  $("encNow").onclick = () => { scrub.value = 0; plot(); };
  $("encArrival").onclick = () => { scrub.value = arrival(); plot(); };
  scrub.oninput = plot;
  $("encSolve").onclick = solve;
  $("encStage").onclick = () => commit(false);
  $("encBrief").onclick = () => commit(true);
  return { action, isCurrent };
};
