(() => {
  "use strict";
  const basePath = window.CBEAMS_BUILD?.basePath || "";
  const UI = TacticalUI, Schema = PatternSchema, $ = id => document.getElementById(id);
  const esc = UI.escape, clone = structuredClone, clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const defs = Schema.jsonSchema.$defs, limit = {
    roles: defs.Bundle.properties.roles.maxItems, nodes: defs.Bundle.properties.nodes.maxItems,
    members: defs.Node.properties.members.maxItems, formations: defs.Node.properties.formations.maxItems, depth: 3, expanded: 16,
  };
  const frames = { leadVelocity: "Lead velocity", bodyNormal: "Body normal", contactBearing: "Contact bearing", map: "Map heading" };
  const names = { "no-cue": "No cue", "bearing-only": "Bearing only", "noisy-range": "Noisy range",
    "suspected-payload": "Suspected payload", "expired-cue": "Expired cue", loss: "Hardware loss" };
  const number = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
  const fmt = n => Number.isFinite(n) ? number.format(n) : "—";
  const signed = n => n > 0 ? `+${fmt(n)}` : fmt(n).replace("-", "−");
  const words = s => String(s).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ").toLowerCase();
  const option = (v, text, value) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(text)}</option>`;
  const button = (text, action, attrs = "") => `<button type="button" data-action="${action}" ${attrs}>${text}</button>`;
  const icon = (kind, label, action, attrs = "") =>
    button(UI.icon(kind), action, `class="icon-button" aria-label="${esc(label)}" data-tip="${esc(label)}" ${attrs}`);
  const partRole = (b, part) => part.kind === "node" ? b.nodes.find(n => n.key === part.node).leadRole : part.role;
  const makeRole = (key, label) => ({ key, label, kit: [{ kind: "drive", count: 1 }], program: {} });
  const makeNode = (key, leadRole) => ({ key, leadRole, members: [], formations: [{
    key: "standard", label: "Standard", frame: { kind: "leadVelocity" }, slots: [],
    zone: { kind: "disc", radiusKm: 1000 }, approach: { timeoutSeconds: 700, positionToleranceKm: 10, velocityToleranceKmS: 1 },
  }], defaultFormation: "standard", choose: [], recall: { beforeLeadFlight: "recall", timeoutSeconds: 1200 } });
  const blank = () => ({ format: Schema.FORMAT, title: "Untitled pattern", root: "root",
    roles: [makeRole("lead", "Lead")], nodes: [makeNode("root", "lead")] });
  const state = { bundle: blank(), draftId: crypto.randomUUID(), revision: 0, dirty: false, record: null,
    busy: false, conflict: null, operationError: null, branch: ["root"], variant: "standard", selection: null,
    panel: "", gesture: null, view: null, markerKey: "", moveSelection: false,
    credential: "", compileAvailable: false,
    library: { access: "loading", page: 0, cursors: [null], rows: [], selected: null, child: false, call: 0 },
    roleDraftIds: new Map(), reviews: new Map(), doctrineErrors: new Map(), compileNotes: new Map(), undo: [], redo: [],
  };
  const node = () => state.bundle.nodes.find(n => n.key === state.branch.at(-1));
  const formation = () => node().formations.find(f => f.key === state.variant);
  const member = () => node().members.find(m => m.key === state.selection);
  const slot = () => formation().slots.find(s => s.member === state.selection);
  const role = () => state.bundle.roles.find(r => r.key === (member() ? partRole(state.bundle, member().part) : node().leadRole));
  const nodePath = () => `$.nodes[${state.bundle.nodes.indexOf(node())}]`;
  const formationPath = () => `${nodePath()}.formations[${node().formations.indexOf(formation())}]`;
  const rolePath = () => `$.roles[${state.bundle.roles.indexOf(role())}]`;
  const slotPath = () => `${formationPath()}.slots[${formation().slots.indexOf(slot())}]`;
  const fieldLabel = (path, label, content) => {
    const id = `field-${path.slice(2).replaceAll(/[^a-zA-Z0-9]+/g, "-")}`;
    return `<label><span id="${id}-label">${esc(label)}</span>${content(`data-field="${esc(path)}" aria-labelledby="${id}-label" aria-describedby="${id}-error"`)}
      <span class="field-error" id="${id}-error" hidden></span></label>`;
  };
  const pathField = (path, label, value, attrs = "") => fieldLabel(path, label,
    a => `<input ${a} value="${esc(value)}" ${attrs}>`);
  const pathSelect = (path, label, opts, value) => fieldLabel(path, label,
    a => `<select ${a}>${Object.entries(opts).map(([v, t]) => option(v, t, value)).join("")}</select>`);
  const numeric = (min, max, step = "any") => `type="number" min="${min}" max="${max}" step="${step}"`;
  const countEdits = new Map(), countKey = kind => JSON.stringify([node().key, state.selection, kind]);
  const announceKit = text => { $("kit-pickup-status").textContent = text; };
  const forkTitle = title => `${title.slice(0, 53).trimEnd()} (fork)`;
  function unavailable(element, ...reasons) {
    const tip = element.dataset.tip;
    UI.controlAvailability(element, reasons.filter(Boolean));
    if (element.getAttribute("aria-disabled") === "true") element.removeAttribute("title");
    if (!element.dataset.tip) delete element.dataset.tip;
    if (tip !== element.dataset.tip) document.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { detail: element }));
  }
  const showError = (element, value) => { element.textContent = value || ""; element.hidden = !value; };
  const value = v => typeof v === "object" ? JSON.stringify(v) : String(v);
  const issueText = (issue, fallback) => issue ? `${issue.repair}${fallback?.code === "PATTERN_UNSUPPORTED" ?
    ` Supported condition: ${issue.bound}.` : fallback?.code === "PATTERN_AUTHORITY" && issue.actual ?
      ` Write outside the allowed scope: ${issue.actual}.` : ""}` :
    (fallback?.message || fallback?.error || "Workshop request failed.");
  const diagnostic = (path, repair) => ({ issues: [{ path, repair }] });
  let gestureStatusTimer;
  function gestureStatus(text, clear = false, visible = false) {
    const status = $("gesture-status");
    clearTimeout(gestureStatusTimer);
    status.textContent = text;
    const notice = $("draft-notice");
    notice.textContent = visible ? text : ""; notice.hidden = !visible || !text;
    if (clear) gestureStatusTimer = setTimeout(() => gestureStatus(""), 4500);
  }
  const busyReason = () => state.busy && "Another library operation is in progress.";
  const disconnected = () => !state.credential && (state.library.access === "unavailable" ?
    "This host has no available workshop library." : "Connect the workshop in Library.");
  const uniq = (items, base) => {
    const keys = new Set(items.map(x => typeof x === "string" ? x : x.key));
    if (!keys.has(base)) return base;
    for (let i = 2; ; i++) {
      const suffix = `-${i}`, key = base.slice(0, 32 - suffix.length) + suffix;
      if (!keys.has(key)) return key;
    }
  };
  function tree(b = state.bundle) {
    const nodes = new Map(b.nodes.map(n => [n.key, n])), memo = new Map(), active = new Set(), levels = new Map();
    function walk(key) {
      if (memo.has(key)) return memo.get(key);
      if (active.has(key)) return { depth: Infinity, expanded: Infinity };
      active.add(key);
      const n = nodes.get(key), children = new Map(n.members.map(m =>
        [m.key, m.part.kind === "node" ? walk(m.part.node) : { depth: 1, expanded: 0 }]));
      const info = { depth: Math.max(0, ...[...children.values()].map(x => x.depth)) + 1,
        expanded: Math.max(0, ...n.formations.map(f => f.slots.reduce((sum, s) => sum + 1 + (children.get(s.member)?.expanded || 0), 0))) };
      active.delete(key); memo.set(key, info); return info;
    }
    function reach(key, level) {
      if (levels.get(key) >= level || level > limit.depth + 1) return;
      levels.set(key, level);
      for (const m of nodes.get(key).members) if (m.part.kind === "node") reach(m.part.node, level + 1);
    }
    const result = walk(b.root); reach(b.root, 1);
    return { ...result, levels, heights: memo };
  }
  function prune() {
    const b = state.bundle, nodes = new Set(), roles = new Set();
    function visit(n) {
      if (nodes.has(n.key)) return;
      nodes.add(n.key); roles.add(n.leadRole);
      for (const { part } of n.members) if (part.kind === "role") roles.add(part.role);
      else visit(b.nodes.find(n => n.key === part.node));
    }
    visit(b.nodes.find(n => n.key === b.root));
    b.nodes = b.nodes.filter(n => nodes.has(n.key)); b.roles = b.roles.filter(r => roles.has(r.key));
  }
  const activeReview = () => state.reviews.get(role()?.key);
  const reviewCurrent = job => state.reviews.get(job.draft.roleKey) === job;
  const stopCompile = job => {
    if (job?.status !== "compiling" || !job.id || job.stopping) return;
    job.stopping = true;
    void api("/cancel", { body: { jobId: job.id } }).catch(() => {});
  };
  function cancelReview(key = role()?.key) {
    const job = state.reviews.get(key);
    stopCompile(job); job?.call.abort(); state.reviews.delete(key);
    state.doctrineErrors.delete(key);
  }
  function cancelReviews() {
    for (const key of state.reviews.keys()) cancelReview(key);
    state.doctrineErrors.clear();
  }
  function edited({ metadata = false, structural = false, intentChanged = false } = {}) {
    const r = role(), interrupted = intentChanged && state.reviews.get(r?.key)?.mode === "compile" &&
      state.reviews.get(r.key)?.status === "compiling";
    state.revision++; state.dirty = true; state.operationError = null; state.compositionError = null;
    if (!structural && !metadata) { state.undo.length = 0; state.redo.length = 0; }
    if (metadata) for (const snapshot of [...state.undo, ...state.redo]) metadata(snapshot.bundle);
    if (!metadata) cancelReviews();
    if (interrupted) state.compileNotes.set(r.key, "Compile cancelled: intent changed.");
    refreshReview();
  }
  const structure = () => ({ bundle: clone(state.bundle), branch: [...state.branch], variant: state.variant,
    selection: state.selection, panel: state.panel, memberSource: state.memberSource, kitKind: state.kitKind });
  function recordStructure(removed, kit = false) {
    state.undo.push({ ...structure(), removed, kit });
    if (state.undo.length > 20) state.undo.shift();
    state.redo.length = 0;
  }
  function traverseHistory(from, to) {
    if (!from.length || state.busy) return;
    finishGesture(false);
    const { removed, kit, ...snapshot } = from.pop(), undo = from === state.undo;
    const focused = document.activeElement?.id, kitFocus = $("selection-editor").contains(document.activeElement);
    to.push({ ...structure(), removed, kit }); Object.assign(state, snapshot);
    state.moveSelection = true; edited({ structural: true }); render({ fit: !kit });
    (kitFocus && state.panel === "kit" && ($(focused) || $("module-count")) ||
      marker(state.selection) || $("composition-toggle"))?.focus({ preventScroll: true });
    gestureStatus(removed ? undo ? `Restored ${removed}.` : `Removed ${removed} · Undo (⌘Z / Ctrl+Z)` :
      `${kit ? "Kit" : "Structural"} change ${undo ? "undone" : "redone"}.`, true, true);
  }
  function setDraft(record, unsavedBundle) {
    gestureStatus("");
    cancelReviews();
    const bundle = unsavedBundle || record?.bundle || blank();
    Object.assign(state, { bundle, draftId: crypto.randomUUID(), revision: 0,
      record: record && { id: record.id, revision: record.revision }, dirty: !!unsavedBundle, conflict: null,
      operationError: null, compositionError: null, branch: [bundle.root], selection: null,
      panel: "", gesture: null, memberSource: "", kitKind: null, moveSelection: true });
    state.variant = node().defaultFormation; state.roleDraftIds.clear(); state.compileNotes.clear();
    if (countEdits.size) announceKit("Module count edits cancelled: pattern replaced.");
    countEdits.clear();
    state.undo.length = 0; state.redo.length = 0;
    $("formation-settings").hidden = true; $("formation-precision").setAttribute("aria-expanded", "false");
    render({ fit: true });
  }
  async function mayReplace() {
    if (!state.dirty && !state.reviews.size && !countEdits.size) return true;
    const dialog = $("discard");
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "discard"), { once: true }));
  }
  function validateDraft() {
    try { Schema.validate(state.bundle); return null; }
    catch (error) { return error; }
  }
  function applyErrors(error) {
    const title = $("pattern-title");
    for (const el of document.querySelectorAll("[data-field][aria-invalid], #pattern-title[aria-invalid], .slot[aria-invalid]"))
      el.removeAttribute("aria-invalid");
    for (const el of document.querySelectorAll("[data-field] + .field-error, #title-error, #selection-error"))
      showError(el);
    const i = error?.issues?.[0], path = i?.path;
    if (!error) return "";
    const text = path === "$.title" ? (state.bundle.title.length > 60 ? "Use at most 60 characters." : "Enter a nonblank pattern title.") : issueText(i, error);
    let located = false;
    if (path === "$.title") {
      title.setAttribute("aria-invalid", "true"); showError($("title-error"), text); located = true;
    } else {
      const field = [...document.querySelectorAll("[data-field]")].find(el => el.dataset.field === path && el.getClientRects().length);
      if (field) {
        field.setAttribute("aria-invalid", "true");
        if (field.nextElementSibling?.classList.contains("field-error")) showError(field.nextElementSibling, text);
        located = true;
      } else if (path?.startsWith(`${rolePath()}.kit`) && state.panel === "kit") {
        showError($("selection-error"), text); located = true;
      }
      else if (path?.startsWith(`${formationPath()}.slots[`)) {
        const index = Number(path.match(/\.slots\[(\d+)\]/)?.[1]);
        const key = formation().slots[index]?.member;
        marker(key)?.setAttribute("aria-invalid", "true");
        if (key === state.selection) { showError($("selection-error"), text); located = true; }
      }
    }
    return !located && path && path !== "$" ? `${path.slice(2)}: ${text}` : text;
  }
  function refreshSave() {
    const error = validateDraft(), errorText = applyErrors(error || state.operationError);
    const { issues: countIssues, cancelled } = reviewCountEdits();
    if (cancelled.length) announceKit(cancelled.join(" "));
    const [errorRole, pendingError] = state.doctrineErrors.entries().next().value || [];
    const doctrineWarning = pendingError && (state.panel !== "doctrine" || role()?.key !== errorRole) &&
      issueText(pendingError.issues?.[0], pendingError);
    UI.countIssueAction($("pattern-count-issue"), state.busy ? [] : countIssues);
    const reasons = [disconnected(), busyReason(), ...countIssues.map(issue => issue.reason), error && errorText,
      state.gesture?.moved && "Drop or cancel the slot before saving.",
      state.reviews.size && "Accept or dismiss outstanding doctrine reviews first."];
    unavailable($("save"), ...reasons, state.conflict && "Open the latest revision or save this draft as a fork.",
      state.record && !state.dirty && "Make an edit before saving another revision.");
    unavailable($("save-fork"), ...reasons);
    unavailable($("test-in-skirmish"), busyReason(), disconnected(), (!state.record || state.dirty) && "Save this revision before testing.",
      state.branch.length !== 1 && "Select a root formation to test.", !formation().slots.length && "Choose a formation with deployed slots.");
    unavailable($("load-head"), disconnected(), busyReason());
    $("conflict").hidden = !state.conflict;
    if (state.conflict) {
      $("conflict-text").textContent = `Revision conflict · r${state.record.revision} → r${state.conflict}`;
      $("load-head").textContent = `Open revision ${state.conflict}…`;
    }
    const status = state.busy ? "Library working…" : state.reviews.size ?
      ([...state.reviews.values()].some(job => job.status === "compiling") ? "Compiling doctrine" : "Review pending") :
      state.dirty || !state.record ? "Unsaved draft" : "Saved";
    $("draft-state").textContent = state.record ? `Revision ${state.record.revision} · ${status}` : status;
    $("title-count").textContent = `${state.bundle.title.length}/60`;
    unavailable($("undo-structure"), busyReason(), !state.undo.length && "No structural change to undo.");
    unavailable($("redo-structure"), busyReason(), !state.redo.length && "No structural change to redo.");
    showError($("draft-error"), [errorText, doctrineWarning].filter(Boolean).join(" "));
    boundSelection();
  }
  function updateCounts() {
    const { depth, expanded } = tree(), text = `Depth ${fmt(depth)}/${limit.depth} · ${fmt(expanded)}/${limit.expanded} expanded slots`;
    const type = $("pattern-type"), launchable = Schema.launchable(state.bundle);
    type.textContent = launchable ? "Launchable" : "Kit";
    type.dataset.tip = launchable ? "At least one formation has detachable slots." : "No detachable slots. Use this kit in fleet assembly.";
    const counts = $("tree-counts"); counts.textContent = text;
    counts.classList.toggle("work-amber", depth > limit.depth || expanded > limit.expanded);
    counts.dataset.tip = "Worst case across all variants, including repeated child patterns.";
    const composition = $("composition-counts");
    composition.textContent = `${fmt(expanded)}/${limit.expanded} expanded slots · ${node().members.length}/${limit.members} members here`;
  }
  function renderHeader() {
    if (document.activeElement !== $("pattern-title")) $("pattern-title").value = state.bundle.title;
    const n = node(), labels = state.branch.map(key => nodeLabel(state.bundle.nodes.find(p => p.key === key))), trail = labels.join(" › ");
    $("node-path").innerHTML = (state.branch.length > 1 ? icon("previous", "Return to parent pattern", "parent") : "") +
      `<span class="branch-current" data-tip="${esc(trail)}" aria-label="${esc(trail)}" ${labels.length > 1 ? 'tabindex="0"' : ""}>${
        labels.length > 1 ? '<span aria-hidden="true">… › </span>' : ""}<strong>${esc(labels.at(-1))}</strong></span>`;
    $("variants").innerHTML = n.formations.map(f => `<button type="button" role="tab" aria-controls="plot"
      aria-selected="${f.key === state.variant}" tabindex="${f.key === state.variant ? 0 : -1}" data-variant="${esc(f.key)}"
      data-tip="${esc(`${f.label}${f.key === n.defaultFormation ? " · Default" : ""}`)}">${esc(f.label)}${f.key === n.defaultFormation ? " ◇" : ""}</button>`).join("");
    unavailable($("add-variant"), n.formations.length >= limit.formations && `At most ${limit.formations} variants per node.`);
    updateCounts();
  }
  const roleForNode = n => state.bundle.roles.find(r => r.key === n.leadRole);
  const nodeLabel = n => n.key === state.bundle.root ? "Root formation" : n.label || roleForNode(n).label;
  const memberLabel = m => m.part.kind === "node" ? nodeLabel(state.bundle.nodes.find(n => n.key === m.part.node))
    : state.bundle.roles.find(r => r.key === m.part.role).label;
  const slotName = m => m.label || m.key;
  function selectionTitle(m = member()) {
    if (!m) return `${role().label}${role().label.toLowerCase() === "lead" ? "" : " · Lead"}`;
    const slot = slotName(m), label = memberLabel(m);
    const name = slot.toLowerCase(), subject = label.toLowerCase();
    return name === subject || name.replace(/ \d+$/, "") === subject ? slot : `${slot} · ${label}`;
  }
  const outsideZone = (s, z = formation().zone) => z.kind === "disc" ? Math.hypot(s.forwardKm, s.lateralKm) > z.radiusKm :
    Math.abs(s.forwardKm) > z.halfForwardKm || Math.abs(s.lateralKm) > z.halfLateralKm;
  const marker = key => [...$("markers").children].find(el => el.dataset.slot === key);
  const liveSlot = s => state.gesture?.key === s.member ? state.gesture.preview : s;
  function gridStep(scale) {
    const ideal = 105 / scale, decade = 10 ** Math.floor(Math.log10(ideal));
    return decade * ([1, 2, 5, 10].find(n => n >= ideal / decade) || 1);
  }
  function fit() {
    const f = formation(), { width, height } = $("plot").getBoundingClientRect();
    const { radiusKm, halfForwardKm, halfLateralKm } = f.zone;
    const x = width * .51, y = height * .48;
    const lateral = Math.max(1, radiusKm || halfLateralKm || 0, ...f.slots.map(s => Math.abs(s.lateralKm || 0)));
    const forward = Math.max(1, radiusKm || halfForwardKm || 0, ...f.slots.map(s => Math.abs(s.forwardKm || 0)));
    const scale = Math.min((width * .255) / lateral, (height * .32) / forward);
    state.view = { x, y, width, height, scale, tick: gridStep(scale) };
    state.moveSelection = true;
  }
  function point(forwardKm, lateralKm) {
    return { x: state.view.x + lateralKm * state.view.scale, y: state.view.y - forwardKm * state.view.scale };
  }
  const line = (x1, y1, x2, y2, css) => `<path d="M${x1} ${y1}L${x2} ${y2}" class="${css}"/>`;
  function measureLabel(s) { return `F ${signed(s.forwardKm)} · L ${signed(s.lateralKm)} km`; }
  function renderPlot() {
    const f = formation(), n = node(), pos = state.view;
    if (!f || !pos) return;
    const { x, y, scale, tick, width, height } = pos;
    const tickPx = tick * scale, left = width * .10, right = width * .90, top = height * .10, bottom = height * .88;
    const grid = [];
    for (let i = -Math.ceil(x / tickPx); i <= Math.ceil((width - x) / tickPx); i++) {
      const at = x + i * tickPx;
      if (at < left || at > right || !i) continue;
      grid.push(line(at, top, at, bottom, "grid"), line(at, y - 4, at, y + 4, "axis"),
        `<text x="${at}" y="${y + 23}" text-anchor="middle">${signed(i * tick)}</text>`);
    }
    for (let i = -Math.ceil(y / tickPx); i <= Math.ceil((height - y) / tickPx); i++) {
      const at = y + i * tickPx;
      if (at < top || at > bottom || !i) continue;
      grid.push(line(left, at, right, at, "grid"), line(x - 4, at, x + 4, at, "axis"),
        `<text x="${x - 11}" y="${at + 4}" text-anchor="end">${signed(-i * tick)}</text>`);
    }
    const z = f.zone, rx = Math.max(0, (z.radiusKm || z.halfLateralKm || 0) * scale), ry = Math.max(0, (z.radiusKm || z.halfForwardKm || 0) * scale);
    const zone = z.kind === "disc" ? `<circle cx="${x}" cy="${y}" r="${rx}" class="zone"/>` :
      `<rect x="${x - rx}" y="${y - ry}" width="${rx * 2}" height="${ry * 2}" class="zone"/>`;
    const reference = frames[f.frame.kind] + (({
      bodyNormal: ` · ${f.frame.bodyInput}`, contactBearing: ` · ${f.frame.contactInput}`, map: ` · ${fmt(f.frame.angleRad)} rad`,
    })[f.frame.kind] ?? "");
    const ties = f.slots.map(raw => {
      const s = liveSlot(raw), p = point(s.forwardKm, s.lateralKm);
      return line(x, y, p.x, p.y, s.member === state.selection ? "active-tie" : "tie");
    });
    let active = state.gesture?.moved ? state.gesture.preview : null;
    if (active) {
      const p = point(active.forwardKm, active.lateralKm);
      active = `<text id="movement-label" x="${p.x + 23}" y="${p.y - 12}">${esc(measureLabel(active))}</text>`;
    }
    $("geometry").innerHTML = `${grid.join("")}${zone}${line(left, y, right, y, "axis")}${line(x, top, x, bottom, "axis")}
      <path d="M${x} ${top - 7}l-4 9h8z M${right + 7} ${y}l-9 -4v8z" class="axis-tip"/>
      <text class="axis-label" id="forward-axis-label" x="${x + 12}" y="${top + 2}">FORWARD · ${esc(reference)}</text>
      <text class="axis-label" x="${right - 6}" y="${y - 11}" text-anchor="end">LATERAL</text>
      ${ties.join("")}${active || ""}
      ${line(left, bottom + 45, left + tickPx, bottom + 45, "axis")}
      ${line(left, bottom + 40, left, bottom + 50, "axis")}${line(left + tickPx, bottom + 40, left + tickPx, bottom + 50, "axis")}
      <text x="${left}" y="${bottom + 69}">${fmt(tick)} km</text>`;
    const markers = $("markers"), keys = ["@lead", ...f.slots.map(s => s.member)], key = keys.join("/");
    if (key !== state.markerKey) {
      markers.replaceChildren(...keys.map(k => {
        const el = document.createElement("button"), lead = k === "@lead";
        el.type = "button"; el.className = `slot${lead ? " lead" : ""}`; el.dataset.slot = k;
        el.innerHTML = `<svg class="slot-mark" viewBox="-12 -12 24 24" fill="none" stroke="currentColor" stroke-width="1.25" aria-hidden="true">${
          lead ? '<circle r="9"/><path d="M0 -7L4 5L0 3L-4 5Z" fill="currentColor"/>' :
            '<path d="M0 -8L7 6L0 3L-7 6Z" fill="currentColor"/><path class="child-bracket" d="M-10 -4v11h5m15 -11v11H5"/>'}</svg><span class="slot-label"></span>`;
        return el;
      }));
      state.markerKey = key;
    }
    for (const k of keys) {
      const el = marker(k), s = f.slots.find(s => s.member === k), lead = !s, sample = s && liveSlot(s);
      const m = s && n.members.find(m => m.key === k);
      const outside = sample && outsideZone(sample, z);
      const label = lead ? (roleForNode(n).label.toLowerCase() === "lead" ? "Lead" : `${roleForNode(n).label} · Lead`) :
        `${selectionTitle(m)}${outside ? " · Outside zone" : ""}`;
      const { x: mx, y: my } = sample ? point(sample.forwardKm, sample.lateralKm) : { x, y };
      const text = el.querySelector(".slot-label");
      text.textContent = label;
      text.classList.toggle("raised", my > y + 15);
      el.querySelector(".child-bracket")?.toggleAttribute("hidden", m?.part.kind !== "node");
      el.setAttribute("aria-label", lead ? `Lead: ${roleForNode(n).label}` : `Slot ${slotName(m)}: ${memberLabel(m)}`);
      if (s) el.setAttribute("aria-description", `${measureLabel(sample)}.${outside ? " Outside zone." : ""} Space to pick up, arrows to move, Enter to drop, Escape to cancel.`);
      el.toggleAttribute("data-outside", !!outside);
      el.setAttribute("aria-pressed", String(state.selection === k));
      el.toggleAttribute("data-moving", state.gesture?.key === k && state.gesture.moved);
      el.tabIndex = mx < 0 || my < 0 || mx > width || my > height ? -1 : 0;
      el.style.left = `${mx}px`; el.style.top = `${my}px`;
    }
    const a = f.approach, zoneLabel = z.kind === "disc" ? `Disc R ${fmt(z.radiusKm)} km` :
      `Box ±${fmt(z.halfForwardKm)} F / ±${fmt(z.halfLateralKm)} L km`;
    const note = $("formation-precision");
    note.innerHTML = `${UI.icon("precision")}<span>${zoneLabel}</span><span>·</span><span>${fmt(a.timeoutSeconds)} s approach</span>`;
    if ($("formation-settings").hidden) note.dataset.tip = `Zone and approach precision\nPosition tolerance ${fmt(a.positionToleranceKm)} km · velocity tolerance ${fmt(a.velocityToleranceKmS)} km/s`;
    else delete note.dataset.tip;
  }
  function placeSelection() {
    const el = $("selection"), mark = marker(state.selection);
    if (el.hidden || !mark || !state.moveSelection) return;
    const rects = [...$("markers").querySelectorAll(".slot,.slot-label"), $("forward-axis-label")].map(el => el.getBoundingClientRect());
    el.style.removeProperty("--selection-top"); el.style.removeProperty("--selection-bottom");
    const anchor = mark.getBoundingClientRect();
    const obstacles = ["draft-tools", "save-tools", "library", "composition", "formation-note", "formation-settings"].map($)
      .filter(el => !el.hidden).map(el => el.getBoundingClientRect());
    const locate = () => UI.placeOverlay({ width: el.offsetWidth, height: el.offsetHeight, x: (anchor.left + anchor.right) / 2,
      y: (anchor.top + anchor.bottom) / 2, protectedRects: rects, anchorRects: [anchor], hardObstacles: [...obstacles, anchor], nearAnchor: true });
    let at = locate();
    if (!at && state.panel) {
      const focused = $("selection-editor").contains(document.activeElement);
      state.panel = ""; renderSelection(); refreshSave();
      if (focused) $("selection-close").focus({ preventScroll: true });
      at = locate();
    }
    if (!at) { el.hidden = true; return; }
    el.style.left = `${at.left}px`; el.style.top = `${at.top}px`; state.moveSelection = false;
    el.style.setProperty("--selection-top", `${at.top}px`);
    boundSelection();
    renderPlot();
  }
  function boundSelection() {
    const el = $("selection");
    if (el.hidden) return;
    const r = el.getBoundingClientRect(), save = $("save-tools").getBoundingClientRect();
    el.style.setProperty("--selection-bottom", `${r.right > save.left && r.left < save.right && r.top < save.top ?
      innerHeight - save.top + 8 : 12}px`);
  }
  function render({ fit: refit = false } = {}) {
    renderHeader();
    if (refit || !state.view) fit();
    renderPlot(); renderComposition(); renderFormationSettings(); renderSelection(); refreshSave(); placeSelection();
  }
  function defaultFrame(kind) {
    if (kind === "bodyNormal") return { kind, bodyInput: "primary" };
    if (kind === "contactBearing") return { kind, contactInput: "cue" };
    return kind === "map" ? { kind, angleRad: 0 } : { kind };
  }
  function renderFormationSettings() {
    const el = $("formation-settings");
    if (el.hidden) return;
    const f = formation(), n = node(), p = formationPath(), z = f.zone, a = f.approach;
    const bodyInputs = Object.fromEntries(n.formations.filter(v => v.frame.kind === "bodyNormal" && v.frame.bodyInput)
      .map(v => [v.frame.bodyInput, v.frame.bodyInput]));
    const rules = n.choose.map((r, i) => [r, i]).filter(([r]) => r.formation === f.key);
    el.innerHTML = `<h2>Formation precision</h2><div class="work-fields">
      ${pathField(`${p}.label`, "Variant name", f.label)}
      ${pathSelect(`${p}.frame.kind`, "Reference axis", frames, f.frame.kind)}
      ${f.frame.kind === "map" ? pathField(`${p}.frame.angleRad`, "Map heading (rad)", f.frame.angleRad, numeric(-Math.PI, Math.PI)) : ""}
      ${f.frame.kind === "bodyNormal" ? pathField(`${p}.frame.bodyInput`, "Body input", f.frame.bodyInput) : ""}
      ${f.frame.kind === "contactBearing" ? pathField(`${p}.frame.contactInput`, "Contact input", f.frame.contactInput) : ""}
      ${pathSelect(`${p}.zone.kind`, "Zone shape", { disc: "Disc", box: "Box" }, z.kind)}
      ${z.kind === "disc" ? pathField(`${p}.zone.radiusKm`, "Radius (km)", z.radiusKm, numeric(.001, 100000)) :
        pathField(`${p}.zone.halfForwardKm`, "Forward half-span (km)", z.halfForwardKm, numeric(.001, 100000)) +
        pathField(`${p}.zone.halfLateralKm`, "Lateral half-span (km)", z.halfLateralKm, numeric(.001, 100000))}
      ${pathField(`${p}.approach.timeoutSeconds`, "Approach timeout (s)", a.timeoutSeconds, numeric(5, 86400))}
      ${pathField(`${p}.approach.positionToleranceKm`, "Position tolerance (km)", a.positionToleranceKm, numeric(1, 10000))}
      ${pathField(`${p}.approach.velocityToleranceKmS`, "Velocity tolerance (km/s)", a.velocityToleranceKmS, numeric(.01, 600))}
    </div><div class="work-row variant-actions">
      ${button("Make default", "default-variant")}${icon("close", "Remove variant", "remove-variant")}
      ${button("Add low-orbit rule", "add-orbit")}
    </div>${rules.map(([r, i]) => {
      const path = `${nodePath()}.choose[${i}]`;
      return `<div class="orbit-rule"><div class="work-row"><h3>Low orbit</h3>${icon("close", "Remove low-orbit rule", "remove-orbit", `data-index="${i}"`)}</div>
        <div class="work-fields">
          ${pathSelect(`${path}.when.bodyInput`, "Body input", { [r.when.bodyInput]: r.when.bodyInput, ...bodyInputs }, r.when.bodyInput)}
          ${pathField(`${path}.dwellSeconds`, "Dwell (s)", r.dwellSeconds, numeric(5, 600))}
          ${pathField(`${path}.when.enterAltitudeKm`, "Enter altitude (km)", r.when.enterAltitudeKm, numeric(.001, 100000))}
          ${pathField(`${path}.when.exitAltitudeKm`, "Exit altitude (km)", r.when.exitAltitudeKm, numeric(.001, 100000))}
        </div></div>`;
    }).join("")}`;
    unavailable(el.querySelector('[data-action="default-variant"]'), f.key === n.defaultFormation && "This is the default variant.");
    unavailable(el.querySelector('[data-action="remove-variant"]'), f.key === n.defaultFormation && "Choose another default variant first.",
      rules.length && "Remove this variant’s low-orbit rules first.",
      f.slots.some(s => !canRemoveSlot(s.member)) && "Move or remove members used by dispatch before removing this variant.");
    unavailable(el.querySelector('[data-action="add-orbit"]'), !Object.keys(bodyInputs).length && "Declare a Body normal frame on this node first.",
      n.choose.length >= defs.Node.properties.choose.maxItems && "This node has the maximum number of variant rules.");
  }
  const memberDispatch = key => node().coordinator?.some(r => r.members.keys.includes(key));
  function canRemoveSlot(key) {
    return node().formations.some(f => f.key !== state.variant && f.slots.some(s => s.member === key)) || !memberDispatch(key);
  }
  function intersectsBranch(key) {
    const seen = new Set();
    function check(k) {
      if (k === node().key) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return state.bundle.nodes.find(n => n.key === k).members.some(m => m.part.kind === "node" && check(m.part.node));
    }
    return check(key);
  }
  function renderComposition() {
    if ($("composition").hidden) return;
    const n = node(), f = formation(), missing = n.members.filter(m => !f.slots.some(s => s.member === m.key));
    const picks = [
      ["", "New role"], ["new-node", "New child pattern"], ["saved", "Saved pattern…"],
      ...missing.map(m => [`member:${m.key}`, `${m.key} · ${memberLabel(m)} (existing slot)`]),
      ...state.bundle.roles.map(r => [`role:${r.key}`, `${r.label}${state.bundle.roles.some(other => other !== r && other.label === r.label) ? ` · ${r.key}` : ""} (role)`]),
      ...state.bundle.nodes.filter(v => !intersectsBranch(v.key)).map(v => [`node:${v.key}`, `${nodeLabel(v)} · ${v.key} (child node)`]),
    ];
    const select = $("member-source");
    if (!picks.some(([k]) => k === state.memberSource)) state.memberSource = "";
    select.innerHTML = picks.map(([k, label]) => option(k, label, state.memberSource)).join("");
    updateAddReasons();
    const list = $("member-list");
    list.innerHTML = n.members.map(m => {
      const inVariant = f.slots.some(s => s.member === m.key), key = esc(m.key);
      return `<div class="work-row member-row">
        <span>${esc(selectionTitle(m))}${m.part.kind === "node" ? " · Child" : ""}</span>
        ${inVariant ? button("Select", "select-member", `data-member="${key}" aria-label="Select ${esc(slotName(m))}"`) :
          button("Place", "place-existing", `data-member="${key}" aria-label="Place ${esc(slotName(m))}"`)}
      </div>`;
    }).join("");
    const advanced = $("node-fields").querySelector("details")?.open;
    $("node-fields").innerHTML = `<details${advanced ? " open" : ""}><summary>Recall policy</summary><div class="work-fields">
      ${pathSelect(`${nodePath()}.recall.beforeLeadFlight`, "Before lead flight", { recall: "Recall first", independent: "Independent" }, n.recall.beforeLeadFlight)}
      ${pathField(`${nodePath()}.recall.timeoutSeconds`, "Recall timeout (s)", n.recall.timeoutSeconds, numeric(5, 86400))}
    </div></details>`;
    showError($("composition-error"), state.compositionError && issueText(state.compositionError.issues?.[0], state.compositionError));
  }
  function slotReasons(source) {
    const reusing = source.startsWith("member:");
    const newRole = source === "" || source === "new-node";
    const { levels, heights } = tree(), height = source.startsWith("node:") ? heights.get(source.slice(5))?.depth : 1;
    return [!reusing && node().members.length >= limit.members && `At most ${limit.members} members per node.`,
      !reusing && levels.get(node().key) + height > limit.depth && "This slot would exceed depth 3. Place it in a parent formation.",
      newRole && state.bundle.roles.length >= limit.roles && `At most ${limit.roles} roles per pattern.`,
      source === "new-node" && state.bundle.nodes.length >= limit.nodes && `At most ${limit.nodes} nodes per pattern.`];
  }
  function updateAddReasons() {
    const source = state.memberSource || "";
    unavailable($("place-member"), ...slotReasons(source));
    $("place-member").textContent = source === "saved" ? "Choose revision" : "Add slot";
  }
  function attachBundle(b, child) {
    const roleKeys = new Map(), nodeKeys = new Map();
    for (const r of child.roles) {
      const key = uniq(b.roles, r.key); roleKeys.set(r.key, key); b.roles.push({ ...clone(r), key });
      for (const row of b.roles.at(-1).program.rows || []) if (row.subject.kind === "role") row.subject.role = key;
    }
    for (const n of child.nodes) {
      const key = uniq(b.nodes, n.key); nodeKeys.set(n.key, key); b.nodes.push({ ...clone(n), key });
    }
    for (const key of nodeKeys.values()) {
      const n = b.nodes.find(n => n.key === key); n.leadRole = roleKeys.get(n.leadRole);
      for (const m of n.members) m.part[m.part.kind] = (m.part.kind === "role" ? roleKeys : nodeKeys).get(m.part[m.part.kind]);
    }
    const root = b.nodes.find(n => n.key === nodeKeys.get(child.root));
    root.label = child.title;
    return { kind: "node", node: root.key };
  }
  function addMember(source, child, duplicate = false) {
    const b = clone(state.bundle), n = b.nodes.find(n => n.key === node().key), f = n.formations.find(f => f.key === state.variant);
    let m, [kind, key] = source.split(":");
    if (kind === "member") m = n.members.find(m => m.key === key);
    else {
      let part;
      if (child) part = attachBundle(b, child);
      else if (kind === "role" || kind === "node") part = { kind, [kind]: key };
      else {
        const roleKey = uniq(b.roles, kind === "new-node" ? "child-lead" : "picket");
        const label = kind === "new-node" ? "Child lead" : "Picket";
        b.roles.push(makeRole(roleKey, kind === "new-node" ? label : b.roles.some(r => r.label === label) ? `${label} ${roleKey.split("-").at(-1)}` : label));
        part = { kind: "role", role: roleKey };
        if (kind === "new-node") {
          const nodeKey = uniq(b.nodes, "child"); b.nodes.push(makeNode(nodeKey, roleKey));
          part = { kind: "node", node: nodeKey };
        }
      }
      const role = b.roles.find(r => r.key === partRole(b, part));
      const base = role.key.replace(/-\d+$/, "");
      let index = 1;
      while (n.members.some(m => m.key === `${base.slice(0, 27)}-${index}`)) index++;
      m = { key: `${base.slice(0, 27)}-${index}`, label: `${role.label.slice(0, 55)} ${index}`, part, required: true, link: { verbs: [] } };
      if (duplicate) Object.assign(m, { label: `${slotName(member()).slice(0, 55)} copy`, required: member().required, link: clone(member().link) });
      n.members.push(m);
    }
    if (!m || f.slots.some(s => s.member === m.key)) return false;
    if (duplicate) {
      const s = slot(), step = Math.max(1, Math.ceil(42 / state.view.scale));
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, -1], [0, 1]]) {
        const forwardKm = s.forwardKm + dy * step, lateralKm = s.lateralKm + dx * step;
        if (Math.abs(forwardKm) > 100000 || Math.abs(lateralKm) > 100000 ||
          f.slots.some(s => s.forwardKm === forwardKm && s.lateralKm === lateralKm)) continue;
        f.slots.push({ member: m.key, forwardKm, lateralKm }); break;
      }
    }
    const radius = Math.max(1, Math.min(80000, (f.zone.radiusKm || Math.min(f.zone.halfLateralKm, f.zone.halfForwardKm) || 1000) * .68));
    for (let i = 0; !f.slots.some(s => s.member === m.key) && i <= limit.members; i++) {
      const angle = Math.PI / 4 - i * Math.PI / 8;
      const forwardKm = Math.round(radius * Math.cos(angle)), lateralKm = Math.round(radius * Math.sin(angle));
      if (f.slots.some(s => s.forwardKm === forwardKm && s.lateralKm === lateralKm)) continue;
      f.slots.push({ member: m.key, forwardKm, lateralKm }); break;
    }
    if (!f.slots.some(s => s.member === m.key)) f.slots.push({ member: m.key, forwardKm: 100 + f.slots.length, lateralKm: 0 });
    const { depth, expanded } = tree(b);
    const cap = depth > limit.depth ? `This attachment would reach depth ${fmt(depth)}; the limit is ${limit.depth}.` :
      expanded > limit.expanded ? `This attachment would expand to ${fmt(expanded)} slots; the limit is ${limit.expanded}.` :
        b.roles.length > limit.roles || b.nodes.length > limit.nodes || n.members.length > limit.members ?
          "This attachment exceeds the node, role or member limit." : "";
    if (cap) {
      state.compositionError = diagnostic("$.nodes", cap); renderComposition(); return false;
    }
    recordStructure(); state.bundle = b;
    state.memberSource = !kind || kind === "new-node" ? `${m.part.kind}:${m.part[m.part.kind]}` : source;
    state.selection = m.key; state.panel = kind ? "" : "kit";
    state.moveSelection = true; edited({ structural: true }); render({ fit: true }); marker(m.key)?.focus({ preventScroll: true });
    return true;
  }
  function forgetUnplaced() {
    const n = node(), active = new Set(n.formations.flatMap(f => f.slots.map(s => s.member)));
    n.members = n.members.filter(m => active.has(m.key)); prune();
  }
  function select(k, { focus = false } = {}) {
    if (k === state.selection) return;
    const previousRole = role()?.key;
    state.selection = k; state.panel = k && role()?.key === previousRole ? state.panel : ""; state.moveSelection = true;
    const pending = [...countEdits.values()].find(edit => edit.node === node().key && edit.slot === k);
    if (pending) state.kitKind = pending.kind;
    else if (role()?.key !== previousRole) state.kitKind = null;
    renderPlot(); renderSelection(); refreshSave(); placeSelection();
    if (focus) marker(k)?.focus({ preventScroll: true });
  }
  function switchVariant(key, focus = false) {
    if (key === state.variant) return;
    finishGesture(false); state.variant = key;
    if (state.selection !== "@lead" && !slot()) { state.selection = null; state.panel = ""; }
    render({ fit: true });
    if (focus) {
      const tab = $("variants").querySelector('[aria-selected="true"]');
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" }); tab?.focus({ preventScroll: true });
    }
  }
  function enterNode(key) {
    finishGesture(false);
    if (key) state.branch.push(key); else state.branch.pop();
    state.variant = node().defaultFormation; state.memberSource = "";
    state.selection = null; state.panel = "";
    render({ fit: true }); marker("@lead")?.focus({ preventScroll: true });
  }
  function renderSelection() {
    kitTransfer.cancel();
    const el = $("selection"), r = role(), m = member(), s = slot();
    el.hidden = !state.selection || !r; if (el.hidden) return;
    el.dataset.panel = state.panel;
    $("selection-title").textContent = selectionTitle();
    $("doctrine-role").textContent = state.panel === "doctrine" ? usageLabel(r).replace("used by", "applies to") : "";
    showCoordinate(s);
    $("selection-coordinate").classList.toggle("work-number", !!s);
    $("edit-child").hidden = m?.part.kind !== "node";
    $("slot-precision").hidden = !m;
    for (const [id, panel] of [["slot-precision", "precision"], ["show-kit", "kit"], ["show-doctrine", "doctrine"]])
      $(id).setAttribute("aria-expanded", String(state.panel === panel));
    const container = $("selection-editor");
    if (state.panel === "kit") renderKit(container, r);
    else if (state.panel === "doctrine") renderDoctrine(container);
    else if (state.panel === "precision" && s) {
      const p = slotPath(), memberPath = `${nodePath()}.members[${node().members.indexOf(m)}]`;
      container.innerHTML = `<div class="work-fields">
        ${pathField(`${memberPath}.label`, "Slot name", m.label || "", `maxlength="60" placeholder="${esc(m.key)}"`)}
        ${pathField(`${p}.forwardKm`, "Forward (km)", s.forwardKm, numeric(-100000, 100000))}
        ${pathField(`${p}.lateralKm`, "Lateral (km)", s.lateralKm, numeric(-100000, 100000))}
      </div><label class="work-row"><input type="checkbox" data-field="${memberPath}.required"${m.required ? " checked" : ""}>Required slot</label>
      <details><summary>Command link verbs</summary><div class="write-choices">${Schema.LINK_VERBS.map(v => `<label>
        <input type="checkbox" data-verb="${v}"${m.link.verbs.includes(v) ? " checked" : ""}>${esc(words(v))}</label>`).join("")}</div></details>
      <div class="work-row slot-actions">${button("Duplicate slot", "duplicate-slot")}
      ${button(node().formations.some(f => f.key !== state.variant && f.slots.some(s => s.member === m.key)) ?
        "Remove from variant" : "Remove member", "remove-slot", 'class="remove-slot"')}</div>`;
      unavailable(container.querySelector(".remove-slot"), !canRemoveSlot(m.key) && "Edit dispatch before removing its last reference to this member.");
      unavailable(container.querySelector('[data-action="duplicate-slot"]'), ...slotReasons(`${m.part.kind}:${m.part[m.part.kind]}`));
    } else container.replaceChildren();
  }
  function showCoordinate(s) {
    const coord = $("selection-coordinate"), outside = s && outsideZone(s);
    coord.textContent = s ? `${measureLabel(s)}${outside ? " · Outside zone" : ""}` : "Origin · 0 km";
    coord.classList.toggle("work-amber", !!outside);
  }
  const kitEditor = $("selection-editor");
  const kitTransfer = UI.moduleTransfer(kitEditor, {
    eligible(source, target) {
      return source?.dataset.moduleSource === (target.dataset.moduleDestination === "kit" ? "palette" : "kit");
    },
    commit(source, target) {
      const { kind, moduleSource } = source.dataset;
      const add = target.dataset.moduleDestination === "kit";
      adjustKit(kind, add ? 1 : -1, moduleSource === "palette" ? `palette-${kind}` : `kit-${kind}`);
    },
    announce(text) {
      const status = $("kit-pickup-status"); if (status) status.textContent = text;
    },
  });
  kitEditor.addEventListener("keydown", e => {
    const source = e.target.closest('[data-module-source="kit"]');
    if (!source || e.defaultPrevented || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const modules = [...kitEditor.querySelectorAll('[data-module-source="kit"]')], i = modules.indexOf(source);
    const next = modules[(i + (["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1) + modules.length) % modules.length];
    e.preventDefault(); source.tabIndex = -1; next.tabIndex = 0; next.focus();
  });
  const kitTotal = r => r.kit.reduce((n, k) => n + k.count, 0);
  const kitCount = (r, kind) => r.kit.find(k => k.kind === kind)?.count || 0;
  const slotSubject = (m, n) => m ? slotName(m) : `${nodeLabel(n)} lead`;
  function openCountEdit(edit) {
    if (state.busy) return;
    const visited = new Set();
    function path(key) {
      if (visited.has(key)) return null;
      visited.add(key);
      if (key === edit.node) return [key];
      for (const m of state.bundle.nodes.find(n => n.key === key).members) {
        const tail = m.part.kind === "node" && path(m.part.node);
        if (tail) return [key, ...tail];
      }
      return null;
    }
    const branch = node().key === edit.node ? state.branch : path(state.bundle.root);
    if (!branch) return;
    finishGesture(false);
    const n = state.bundle.nodes.find(n => n.key === edit.node);
    const target = edit.slot === "@lead" ? null : edit.slot;
    const hasSlot = f => !target || f.slots.some(s => s.member === target);
    const f = n.formations.find(f => f.key === state.variant && hasSlot(f)) ||
      n.formations.find(f => f.key === n.defaultFormation && hasSlot(f)) || n.formations.find(hasSlot);
    if (!f) return;
    Object.assign(state, { branch, variant: f.key, selection: edit.slot, panel: "kit", kitKind: edit.kind, memberSource: "", moveSelection: true });
    render({ fit: true });
    $("module-count")?.focus({ preventScroll: true });
  }
  function reviewCountEdits() {
    const issues = [], cancelled = [];
    for (const [key, edit] of countEdits) {
      const n = state.bundle.nodes.find(n => n.key === edit.node), m = n?.members.find(m => m.key === edit.slot);
      const r = n && state.bundle.roles.find(r => r.key === (m ? partRole(state.bundle, m.part) : n.leadRole));
      const name = m || (n && edit.slot === "@lead") ? slotSubject(m, n) : edit.name;
      if (!r || r.key !== edit.role || edit.slot !== "@lead" && !m || edit.hadModule && !kitCount(r, edit.kind)) {
        countEdits.delete(key); cancelled.push(UI.cancelledCountEdit(edit.kind, name));
      } else {
        const visible = state.panel === "kit" && key === countKey(state.kitKind);
        const subject = m && edit.node !== node().key ? `${name} in ${nodeLabel(n)}` : name;
        const reason = visible ? `${name}: ${edit.message}${edit.invalid ? " Or press Escape in the count field." : ""}` :
          `Use Fix count to edit ${subject}’s ${UI.glyphs[edit.kind][0].toLowerCase()} count.`;
        issues.push({ subject, kind: edit.kind, editor: () => openCountEdit(edit), reason });
      }
    }
    return { issues, cancelled };
  }
  const usageLabel = r => {
    const uses = state.bundle.nodes.reduce((total, n) => total + Number(n.key === state.bundle.root && n.leadRole === r.key) +
      n.members.filter(m => partRole(state.bundle, m.part) === r.key).length, 0);
    return `${r.label} role · used by ${uses} ${uses === 1 ? "slot" : "slots"}`;
  };
  const kitMaximum = Schema.KIT_MODULE_LIMIT;
  const kitLimit = `This role has the maximum ${kitMaximum} modules. Refund one before adding another.`;
  function renderKit(el, r) {
    kitTransfer.cancel();
    const count = Object.fromEntries(r.kit.map(k => [k.kind, k.count]));
    const stats = UI.kitStats(count, FairPlans.MODULE_PHYSICS, FairPlans.MODULE_COSTS);
    const active = state.kitKind ||= UI.moduleKinds(Object.keys(count))[0];
    el.innerHTML = `<div class="work-fields">${pathField(`${rolePath()}.label`, "Role name", r.label)}</div>
      <div class="work-muted role-usage">${esc(usageLabel(r))}</div>
      <div class="module-palette" role="group" aria-label="Module palette">${UI.moduleKinds(Schema.KINDS).map(kind => {
        const cost = FairPlans.MODULE_COSTS[kind];
        const consequence = UI.kitDeltaTip(kind, count, FairPlans.MODULE_PHYSICS, FairPlans.MODULE_COSTS);
        return UI.modulePaletteItem(kind, cost, {
          tip: `Add ${UI.glyphs[kind][0]} · ${UI.points(cost)}${consequence}`,
          attrs: `id="palette-${kind}" data-action="kit-add" data-kind="${kind}" data-module-source="palette" data-tip-avoid="#selection"`,
        });
      }).join("")}
        <button type="button" class="icon-button" id="kit-refund" data-module-destination="refund"
          aria-label="Refund module" data-tip="Drop here to remove one module.">${UI.icon("trash")}</button></div>
      <div class="kit-cluster" tabindex="-1" role="group" id="kit-drop" data-module-destination="kit" aria-label="Role kit">
        ${UI.moduleKinds(Schema.KINDS).filter(kind => count[kind]).flatMap(kind => {
          const label = UI.glyphs[kind][0], n = count[kind];
          return Array.from({ length: n }, (_, i) => UI.moduleBubble(kind, {
            label: `${label}: ${i + 1}${n > 1 ? ` of ${n}` : ""}`,
            tip: `${label} · mass ${FairPlans.MODULE_PHYSICS[kind].mass}`,
            attrs: `id="kit-${kind}${i ? `-${i + 1}` : ""}" data-action="kit-kind" data-kind="${kind}" data-module-source="kit" data-active="${active === kind}" tabindex="${i || kind !== (active && count[active] ? active : UI.moduleKinds(Schema.KINDS).find(key => count[key])) ? -1 : 0}"`,
          }));
        }).join("") || '<span class="muted">Empty kit</span>'}</div>
      ${active ? UI.kitStepper(active, `<input id="module-count" aria-label="${esc(UI.glyphs[active][0])} count" type="number"
        min="0" max="${kitMaximum - stats.count + (count[active] || 0)}" step="1" value="${count[active] || 0}">`,
        'id="kit-minus" data-action="kit-decrement"', 'id="kit-plus" data-action="kit-increment"',
        [!count[active] && "No modules of this kind in the kit.", stats.count >= kitMaximum && kitLimit]) : ""}
      ${active ? UI.kitPurchaseNote("kit-purchase-note", count[active]) : ""}
      ${UI.kitReadout(stats, undefined, { ordinary: true })}`;
    for (const target of el.querySelectorAll('[data-module-source="palette"]'))
      unavailable(target, stats.count >= kitMaximum && kitLimit);
    if (active) {
      const edit = countEdits.get(countKey(active));
      if (edit?.role === r.key && (!edit.hadModule || count[active])) {
        const field = $("module-count"); field.value = edit.value; UI.showKitCountEdit(field, edit);
      }
      updateKitPurchaseNote($("module-count"), count[active]);
    }
  }
  function updateKitPurchaseNote(field, count) {
    $("kit-purchase-note").hidden = !(count > UI.PURCHASE_LIMIT);
    UI.describeKitCount(field);
  }
  function adjustKit(kind, delta, focus) {
    const r = role();
    if (!r || (delta > 0 && kitTotal(r) >= kitMaximum) || (delta < 0 && !kitCount(r, kind))) return;
    announceKit("");
    setKitCount(kitCount(r, kind) + delta, focus, kind);
    announceKit([$("kit-pickup-status").textContent, `${UI.glyphs[kind][0]} ${delta > 0 ? "added" : `refunded. ${UI.undoShortcut()} to undo`}.`].filter(Boolean).join(" "));
  }
  function editKitCount(field, commit = false, cancel = false) {
    const r = role(), kind = state.kitKind, key = countKey(kind);
    const current = kitCount(r, kind), next = field.valueAsNumber;
    const edit = UI.kitCountEdit(field, kind, { limit: kitMaximum, other: kitTotal(r) - current });
    if (cancel || !edit.invalid && (commit || next === current)) {
      countEdits.delete(key);
      UI.showKitCountEdit(field);
      if (cancel) field.value = current;
      else if (next !== current) {
        announceKit("");
        setKitCount(next, document.activeElement === field ? field.id : null);
        announceKit([$("kit-pickup-status").textContent, `${UI.glyphs[kind][0]} count set to ${next}.`].filter(Boolean).join(" "));
      }
    } else {
      countEdits.set(key, { ...edit, node: node().key, slot: state.selection, role: r.key, kind,
        hadModule: current > 0, name: slotSubject(member(), node()) });
      UI.showKitCountEdit(field, edit);
    }
    if (field.isConnected) updateKitPurchaseNote(field, edit.invalid || cancel ? current : next);
    refreshSave();
    state.moveSelection = true; placeSelection();
  }
  function setKitCount(n, focus, k = state.kitKind) {
    const r = role(), previous = r.kit.find(m => m.kind === k);
    const total = kitTotal(r) - (previous?.count || 0);
    if (!Number.isInteger(n) || n < 0 || total + n > kitMaximum) {
      const count = $("module-count"); count.setAttribute("aria-invalid", "true");
      refreshSave();
      showError($("selection-error"), UI.kitCountRange(k, kitMaximum - total, kitMaximum, total));
      return;
    }
    if (n === (previous?.count || 0)) { $("module-count").removeAttribute("aria-invalid"); refreshSave(); return; }
    recordStructure(undefined, true);
    if (!n) r.kit = r.kit.filter(m => m.kind !== k);
    else if (previous) previous.count = n;
    else r.kit.push({ kind: k, count: n });
    edited({ structural: true }); refreshSave(); renderKit($("selection-editor"), r); boundSelection();
    if (focus) {
      const target = $(focus) || $(`palette-${k}`);
      (target?.getAttribute("aria-disabled") === "true" ? $("module-count") || target : target)?.focus({ preventScroll: true });
    }
  }
  const identity = () => `${state.draftId}:${state.revision}`;
  async function loadRevision(ref) {
    if (!await mayReplace()) return false;
    const draft = identity();
    const result = await api("/get", { query: ref });
    if (draft !== identity()) throw diagnostic("$", "The draft changed while opening a revision. Open it again to replace the current edits.");
    setDraft(result); return true;
  }
  async function api(route = "", { query, body, raw, signal, asBlob, credential = state.credential } = {}) {
    const data = raw ?? (body !== undefined ? JSON.stringify(body) : undefined);
    if (data !== undefined && new TextEncoder().encode(data).length > Schema.MAX_BYTES)
      throw diagnostic("$", "The request exceeds 64 KiB. Reduce the pattern size.");
    const response = await fetch(`${basePath}/api/patterns${route}${query ? `?${new URLSearchParams(query)}` : ""}`, {
      method: data === undefined ? "GET" : "POST", cache: "no-store", credentials: "omit", signal,
      headers: { Authorization: `Bearer ${credential}`, ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        ...(["/save", "/compile"].includes(route) ? { Prefer: "cbeams-outcome" } : {}) }, body: data,
    });
    if (!response.ok) throw await response.json();
    if (asBlob) return response.blob();
    const result = await response.json();
    if (result.ok === false) throw result;
    return result;
  }
  function clearImportError() {
    const error = $("import-error");
    showError(error); delete error.dataset.tip; error.removeAttribute("tabindex");
  }
  function showLibrary(show, child = false) {
    const lib = state.library;
    $("library").hidden = !show; $("library-toggle").setAttribute("aria-expanded", String(show));
    if (show) {
      lib.child = child;
      if (!$("import-form").hidden) clearImportError();
      if (!$("composition").hidden) showComposition(false);
      renderLibrary();
      if (state.credential) void listLibrary(lib.page);
      (state.credential ? $("library-refresh") : lib.access === "manual" ? $("capability") : $("library-close")).focus({ preventScroll: true });
    } else {
      if (lib.child) showComposition(true);
      lib.child = false;
      $("library-toggle").focus({ preventScroll: true });
    }
    state.moveSelection = true; placeSelection();
  }
  function renderLibrary() {
    const lib = state.library, row = lib.selected;
    $("connect").hidden = !!state.credential || lib.access !== "manual";
    $("library-content").hidden = !state.credential;
    $("library-count").textContent = lib.count === undefined ? "" : `${lib.count} ${lib.count === 1 ? "pattern" : "patterns"}`;
    $("library-list").innerHTML = lib.rows.map(r => {
      const provenance = r.provenance?.kind === "fork" ? `Forked from ${r.provenance.title} · r${r.provenance.revision}` :
        r.provenance?.kind === "import" ? "Imported" : "";
      const updated = r.updatedAt && new Date(r.updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" });
      return `<li>${button(`<span>${esc(r.title)}<small class="library-provenance">${esc([r.launchable ? "Launchable" : "Kit", updated, provenance].filter(Boolean).join(" · "))}</small></span><span class="work-number">r${r.revision}</span>`,
      "library-row", `aria-label="${esc(r.title)}" data-id="${esc(r.id)}" aria-pressed="${row?.id === r.id}" data-tip="${esc(`${r.title} · ${r.launchable ? `${r.variantCount} variants` : "Kit: no detachable slots"}`)}" data-tip-avoid="#library"`)}</li>`;
    }).join("");
    $("revision-form").hidden = !row;
    if (row) {
      $("library-revision").max = row.revision;
      $("library-revision").value = row.picked ?? row.revision;
      $("revision-range").textContent = `Latest r${row.revision}`;
    }
    $("use-child").hidden = !lib.child;
    updateLibraryControls();
    if (!$("library").hidden) { state.moveSelection = true; placeSelection(); }
  }
  function updateLibraryControls() {
    const lib = state.library, row = lib.selected, rev = $("library-revision").valueAsNumber;
    const revisionReason = !row || !Number.isInteger(rev) || rev < 1 || rev > row.revision ? "Choose a revision from 1 through the latest." : "";
    for (const id of ["open-revision", "fork-revision", "export-revision", "use-child"]) unavailable($(id), busyReason(), revisionReason);
    unavailable($("confirm-fork"), busyReason(), revisionReason, !$("fork-title").value.trim() && "Enter a name for the fork.");
    unavailable($("library-previous"), busyReason(), lib.page === 0 && "This is the first page.");
    unavailable($("library-next"), busyReason(), !lib.next && "There are no more pages.");
    unavailable($("library-refresh"), busyReason());
    unavailable($("pick-import-file"), busyReason());
    unavailable($("import-pattern"), busyReason(), !$("import-file").files.length && "Choose a portable JSON file.");
    $("import-filename").textContent = $("import-file").files[0]?.name || "";
    $("library-revision").setAttribute("aria-invalid", String(!!row && !!revisionReason));
    if (row) {
      if (revisionReason) showError($("library-error"), revisionReason);
      else if ($("library-error").textContent === "Choose a revision from 1 through the latest.") showError($("library-error"));
    }
  }
  async function listLibrary(page = 0, credential) {
    const lib = state.library, call = ++lib.call, cursor = lib.cursors[page];
    try {
      const { rows, count, next, compileAvailable } = await api("", { credential, query: cursor ? { cursor } : undefined });
      if (call !== lib.call) return false;
      if (credential) state.credential = credential;
      state.compileAvailable = compileAvailable === true;
      Object.assign(lib, { rows, count, next, page });
      if (next) lib.cursors[page + 1] = next;
      if (lib.selected) {
        const head = rows.find(r => r.id === lib.selected.id);
        if (head) lib.selected = { ...head, picked: lib.selected.picked };
      }
      renderLibrary(); refreshSave(); return true;
    } catch (error) {
      if (call === lib.call) showError($("library-error"), issueText(error.issues?.[0], error));
      return false;
    }
  }
  async function connectLocal() {
    const lib = state.library;
    try {
      const res = await fetch(`${basePath}/api/patterns/local`, { mode: "same-origin", credentials: "omit", cache: "no-store" });
      if (!res.ok) throw new Error();
      const { capability } = await res.json();
      if (!capability) lib.access = "manual";
      else if (await listLibrary(0, capability)) lib.access = "local";
      else lib.access = "unavailable";
    } catch { lib.access = "unavailable"; }
    if (lib.access === "unavailable") showError($("library-error"), "No workshop library is available on this host.");
    renderLibrary(); refreshSave(); refreshReview();
    const ref = new URLSearchParams(location.search);
    const id = ref.get("pattern"), revision = Number(ref.get("revision"));
    if (!state.credential && id) state.credential = sessionStorage.getItem("cbeams-pattern-test-library");
    if (state.credential && id && Number.isSafeInteger(revision) && revision > 0) {
      try {
        await loadRevision({ id, revision });
        const key = ref.get("formation");
        if (node().formations.some(f => f.key === key)) { state.variant = key; render({ fit: true }); }
      }
      catch (error) { showError($("draft-error"), issueText(error.issues?.[0], error)); }
    } else if (ref.has("test")) showLibrary(true);
    if (lib.access === "manual" && !$("library").hidden && document.activeElement === $("library-close"))
      $("capability").focus({ preventScroll: true });
  }
  async function libraryOperation(run, localError = $("library-error")) {
    if (state.busy) return;
    state.busy = true; showError(localError); updateLibraryControls(); refreshSave(); refreshReview();
    try { await run(); }
    catch (error) {
      const issue = error.issues?.[0];
      if (localError.id === "import-error") {
        const path = issue?.path === "$" ? "" : issue?.path;
        if (path) localError.dataset.tip = path;
        else delete localError.dataset.tip;
        localError.tabIndex = path ? 0 : -1;
      }
      showError(localError, issueText(issue, error));
    }
    finally {
      state.busy = false; updateLibraryControls(); refreshSave(); refreshReview();
      if (localError.id === "import-error") { state.moveSelection = true; placeSelection(); }
    }
  }
  function pickRecord(summary) {
    const lib = state.library;
    lib.selected = { ...summary, picked: summary.revision };
    if (!lib.rows.some(r => r.id === summary.id)) lib.rows = [summary, ...lib.rows];
    renderLibrary();
  }
  async function operateRevision(operation) {
    const row = state.library.selected, revision = $("library-revision").valueAsNumber;
    if (!row || !Number.isInteger(revision) || revision < 1 || revision > row.revision) return;
    await libraryOperation(async () => {
      const ref = { id: row.id, revision };
      if (operation === "open") {
        if (!await loadRevision(ref)) return;
        state.library.child = false; showLibrary(false);
        $("pattern-title").focus();
      } else if (operation === "fork") {
        const result = await api("/fork", { body: { ...ref, title: $("fork-title").value.trim() } });
        $("fork-controls").hidden = true;
        await listLibrary(0); pickRecord(result);
        $("library-status").textContent = `Forked ${result.title} · r${result.revision}`;
        $("open-revision").focus({ preventScroll: true });
      } else if (operation === "export") {
        const blob = await api("/export", { query: ref, asBlob: true });
        const title = JSON.parse(await blob.text()).title;
        const link = document.createElement("a");
        link.download = `${title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "pattern"}.json`;
        link.href = URL.createObjectURL(blob);
        link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 0);
        $("library-status").textContent = `Exported ${title} · r${revision}`;
      } else {
        const draft = identity(), target = `${node().key}:${state.variant}`;
        const result = await api("/get", { query: ref });
        if (draft !== identity() || target !== `${node().key}:${state.variant}`)
          throw diagnostic("$", "The destination changed while loading this child. Choose the child again.");
        showLibrary(false);
        addMember("saved", result.bundle);
      }
    });
  }
  async function save(asFork = false) {
    const rev = state.revision, base = asFork ? null : state.record;
    await libraryOperation(async () => {
      state.operationError = null;
      const body = { ...(base ? { id: base.id } : {}), ...(asFork && state.record ? { forkedFrom: state.record } : {}),
        expectedRevision: base?.revision || 0, bundle: asFork ? { ...state.bundle, title: forkTitle(state.bundle.title) } : state.bundle };
      try {
        const result = await api("/save", { body });
        state.record = { id: result.id, revision: result.revision };
        state.dirty = rev !== state.revision;
        state.conflict = null;
        if (asFork && !state.dirty) { state.bundle.title = result.title; $("pattern-title").value = result.title; renderHeader(); }
        if (!$("library").hidden) { await listLibrary(0); pickRecord(result); }
        if (asFork && result.provenance) gestureStatus(`Forked from ${result.provenance.title} r${result.provenance.revision}`, false, true);
      } catch (error) {
        if (error.code === "PATTERN_CONFLICT" && base) {
          state.conflict = error.issues[0]?.bound;
          refreshSave();
          $("load-head").focus();
        } else state.operationError = error;
      }
    });
  }
  const context = (create = false) => role().authoring || (create ? (role().authoring = { intent: "", allowedWrites: [] }) :
    { intent: "", allowedWrites: [] });
  const supportedWrites = r => Schema.WRITE_FIELDS.filter(field => {
    const kind = field === "flight" ? "drive" : field.split(".")[0];
    return r.kit.some(k => k.kind === kind);
  });
  function renderDoctrine(el) {
    const r = role(), c = context(), open = el.querySelector(".structure-edit")?.open;
    el.innerHTML = `<details id="doctrine-authoring"${activeReview()?.status === "ready" ? "" : " open"}>
      <summary>Intent and write scope</summary>
      <label for="doctrine-intent">Doctrine intent</label><textarea id="doctrine-intent" maxlength="4000" aria-describedby="intent-error"></textarea>
      <div id="intent-error" class="field-error" role="alert" hidden></div>
      <details class="doctrine-scope"${el.querySelector(".doctrine-scope")?.open ? " open" : ""}><summary id="scope-label"></summary>
      <div class="write-groups">${UI.moduleKinds(r.kit.map(k => k.kind)).map(kind => {
        const fields = supportedWrites(r).filter(field => field === "flight" ? kind === "drive" : field.startsWith(`${kind}.`));
        if (!fields.length) return "";
        return `<fieldset><legend>${esc(UI.glyphs[kind][0])}</legend><div class="write-choices">${fields.map(field => {
          const label = words(field.split(".").at(-1));
          return `<label><input type="checkbox" data-write="${field}" aria-label="${field === "flight" ? "flight" : `${kind} · ${esc(label)}`}" ${
            c.allowedWrites.includes(field) ? "checked" : ""}>${esc(label)}</label>`;
        }).join("")}</div></fieldset>`;
      }).join("") || "No installed hardware with writable doctrine."}</div></details>
      <div class="work-row doctrine-actions"><button type="button" id="compile-doctrine">Compile</button></div>
      <details class="structure-edit"${open ? " open" : ""}><summary data-tip="Base aim: fixed for all beams; auto for sensors and lasers; off for sensors. Put outward and cue aim only in named doctrine rows.">Structured program</summary>
        <label class="sr-only" for="structured-program">Structured doctrine JSON</label>
        <textarea id="structured-program" spellcheck="false" maxlength="16000" aria-describedby="structure-error"></textarea>
        <div id="structure-error" class="field-error" role="alert" hidden></div>
        <div class="work-row">${button("Review structured rows", "review-structured")}</div>
      </details></details><div id="doctrine-review"></div>`;
    $("doctrine-intent").value = c.intent;
    $("structured-program").value = c.structured ?? JSON.stringify(r.program, null, 2);
    refreshReview();
  }
  const displayRecord = (obj, omit = []) => Object.entries(obj).filter(([k]) => !omit.includes(k)).map(([k, v]) =>
    `${esc(words(k))}: ${esc(v !== null && typeof v === "object" ? (Array.isArray(v) ? v.join(", ") : Object.values(v).join(" · ")) : value(v))}`).join(" · ");
  function displaySetting(system, settings) {
    const degrees = value => `${Math.round(value * 1800 / Math.PI) / 10}°`;
    const aim = settings.aim?.kind || settings.mode;
    const orders = [
      typeof settings.enabled === "boolean" && (system === "laser" ? settings.enabled ? "Weapons free" : "Hold fire" :
        settings.enabled ? "Enabled" : "Off"),
      typeof settings.active === "boolean" && (settings.active ? "Active ranging" : "Passive listening"),
      settings.effect && ({ conceal: "Conceal emissions", jam: "Jam", none: "Deception off" })[settings.effect],
      ({ manual: "Manual bands", "cloak-vessel": "Cloak vessel", "hide-identity": "Hide identity" })[settings.allocation],
      ({ outward: "Aim outward", cue: "Follow assigned cue", track: "Track assigned cue", auto: "Automatic aim",
        off: "Sensor off", fixed: "Fixed heading", coast: "Coast", burn: "Timed burn" })[aim],
      Number.isFinite(settings.aim?.angleRad ?? settings.heading) && degrees(settings.aim?.angleRad ?? settings.heading),
      Number.isFinite(settings.width) && `${degrees(settings.width)} arc`,
      Number.isFinite(settings.focusWidth) && `${degrees(settings.focusWidth)} focus`,
      settings.policy && ({ coverage: "Wide coverage", precision: "Focus uncertain tracks", pursuit: "Maintain pursuit track" })[settings.policy],
      settings.strategy && (settings.strategy === "cycle" ? "Cycle shield" : "Steady shield"),
      Array.isArray(settings.concealBands) && (settings.concealBands.length ? `Conceal ${settings.concealBands.join(", ")}` : "Clear concealed bands"),
      Array.isArray(settings.projectBands) && (settings.projectBands.length ? `Project ${settings.projectBands.join(", ")}` : "Clear projected bands"),
      settings.schedule && `${Math.round(settings.schedule.duty * 100)}% duty · ${settings.schedule.period} s cycle${
        settings.schedule.phase ? ` · ${settings.schedule.phase} s offset` : ""}`,
      Number.isFinite(settings.maxEvidenceAge) && `Evidence ≤ ${settings.maxEvidenceAge} s old`,
      settings.template && (settings.template.kind === "burn" ?
        `Burn ${degrees(settings.template.headingRad)} · ${Math.round(settings.template.power * 100)}% thrust · ${settings.template.seconds} s` : "Coast"),
      Number.isFinite(settings.duration) && `${settings.duration} s`,
      Number.isFinite(settings.power) && `${Math.round(settings.power * 100)}% thrust`,
    ].filter(Boolean).join(" · ") || "Clear the previous setting";
    return `<div><strong>${esc(UI.glyphs[system]?.[0] || words(system))}</strong> <span class="review-value">${orders}</span></div>`;
  }
  function displayWrites(writes) {
    return writes.map(w => displaySetting(w.system, w)).join("");
  }
  function conditionText(w) {
    const reach = w.trigger === "crossing" ? "crosses the zone boundary" : "is within the zone";
    if (w.kind === "default") return "Whenever this doctrine is active";
    if (w.kind === "assignedBoundaryCue") return `A qualified cue ${reach}`;
    if (w.kind === "assignedBandCue") return `A qualified cue with ${w.band}-band evidence ${reach}`;
    if (w.kind === "lostHardware") return `All ${w.moduleKind} hardware is lost`;
    if (w.kind === "damage") return `The hull loses at least ${w.minHpLoss} HP`;
    if (w.kind === "flightFailed") return "The flight order fails";
    if (w.kind === "incomingBeams") return "Incoming beams are detected";
    return words(w.kind);
  }
  function printProgram(p, before) {
    const old = new Map((before?.rows || []).map(r => [r.key, r]));
    const rowNumber = key => (p.rows || []).findIndex(r => r.key === key) + 1;
    const rows = (p.rows || []).map(r => {
      const change = !before ? "" : !old.has(r.key) ? "Added" : value(old.get(r.key)) !== value(r) ? "Changed" : "";
      old.delete(r.key);
      return `<tr${change ? " data-change" : ""}><td><strong>${esc(conditionText(r.when))}</strong>${change ? ` · ${change}` : ""}
        <details><summary data-tip="${esc(r.key)}">Rule ${rowNumber(r.key)} details</summary><span class="review-value">${displayRecord(r.when, ["kind"]) || "No additional conditions"}</span></details></td>
        <td>${esc(r.subject.role || r.subject.system || (r.subject.kind === "self" ? "This role" : words(r.subject.kind)))}</td><td>${displayWrites(r.writes)}
        ${r.overrides?.length ? `<small>Overrides ${r.overrides.map(key => `rule ${rowNumber(key)}`).join(", ")}</small>` : ""}</td></tr>`;
    });
    for (const r of old.values()) if (before) rows.push(`<tr data-change><td colspan="3" data-tip="${esc(r.key)}">Removed · ${esc(conditionText(r.when))}</td></tr>`);
    return `${p.systems?.length ? `<div class="review-meta"><strong>Base settings</strong>${displayWrites(p.systems)}</div>` : ""}
      ${rows.length ? `<table class="review-table"><thead><tr><th>Condition</th><th>Recipient</th><th>Orders</th></tr></thead><tbody>${rows.join("")}</tbody></table>` :
        "<div class=\"work-muted\">No conditional rows</div>"}
      ${p.doctrines?.length ? `<details class="review-meta"><summary data-tip="${esc(p.doctrine)} · Minimum time before switching: ${p.doctrineDwellSeconds ?? 30} seconds. Recheck conditions every ${p.reviewSeconds ?? 15} seconds.">Starts in this doctrine</summary>
        ${p.doctrines.map((d, index) => `<div>Doctrine ${index + 1} <span class="review-value">· ${d.rows.map(key => `Rule ${rowNumber(key)}`).join(" → ")}</span></div>`).join("")}</details>` : ""}
      ${p.responses?.length ? `<div data-tip="${esc(p.responses.join(", "))}">Prepared responses · ${p.responses.length}</div>` : ""}`;
  }
  function fixtureDisplay(result, program) {
    if (!result) return "";
    const patches = [...result.doctrines.map(d => ["Doctrine orders", d.patch]), ...result.responses.map(r => ["Prepared response", r.patch])];
    if (!patches.length || patches.every(([, patch]) => !Object.keys(patch).length))
      return `<div class="work-muted">Base settings retained</div>${displayWrites(program.systems || [])}`;
    return `<dl class="review-patches">${patches.map(([id, patch]) => {
      const parts = [...Object.entries(patch.systems || {}), ...Object.entries(patch).filter(([k]) => k !== "systems")];
      return `<dt>${esc(id)}</dt><dd>${parts.length ? parts.map(([system, order]) =>
        displaySetting(system, order)).join("") : "Base settings retained"}</dd>`;
    }).join("")}</dl><details><summary>Exact fixture patches</summary><pre class="review-raw">${esc(JSON.stringify(result, null, 2))}</pre></details>`;
  }
  const fixtureEvidence = {
    "no-cue": "No assigned contact is available.", "bearing-only": "Bearing received; range and zone crossing are unknown.",
    "noisy-range": "Range estimate has 300 km positional uncertainty.", "suspected-payload": "Fresh warhead-band evidence; 90% reported confidence.",
    "expired-cue": "The cue has reached its expiration epoch.", loss: "A module kind was lost; no cue is assigned.",
  };
  function fixtureVerdict(job, name) { return job.verdicts?.[name] || ""; }
  function fixtureRows(job) {
    return `<table class="fixture-table"><thead><tr><th>Fixture / evidence</th><th>Actual orders</th><th>Matches intent?</th></tr></thead><tbody>${
      job.result.fixtures.map(name => {
        const label = names[name], verdict = fixtureVerdict(job, name);
        return `<tr><th scope="row">${esc(label)}<small>${esc(fixtureEvidence[name])}</small></th>
          <td>${fixtureDisplay(job.fixtures[name], job.result.program)}</td><td><textarea rows="1" data-expect="${name}" aria-label="Expected orders: ${esc(label)}" placeholder="Expected orders" maxlength="160">${esc(job.expected?.[name] || "")}</textarea>
          <select data-verdict="${name}" aria-label="Verdict: ${esc(label)}">${option("", "Unreviewed", verdict)}${option("pass", "Matches", verdict)}${option("fail", "Mismatch", verdict)}</select></td></tr>`;
      }).join("")}</tbody></table>`;
  }
  function updateFixtureReview(job) {
    const matched = job.result.fixtures.filter(name => fixtureVerdict(job, name) === "pass").length;
    const mismatch = job.result.fixtures.filter(name => fixtureVerdict(job, name) === "fail").length;
    const summary = $("fixture-summary");
    if (summary) summary.textContent = `${matched}/${job.result.fixtures.length} match intent${mismatch ? ` · ${mismatch} mismatch` : ""}`;
    for (const name of job.fixtures ? job.result.fixtures : []) unavailable(document.querySelector(`[data-verdict="${name}"]`),
      !job.expected?.[name]?.trim() && "Enter the expected orders before recording a verdict.");
    unavailable(document.querySelector('[data-action="accept"]'), !job.fixtures && "Run the fixture suite first.",
      job.fixtures && matched !== job.result.fixtures.length && "Confirm that every fixture matches your intent.",
      job.accepting && "Accepting the proposal.");
  }
  function refreshReview() {
    const target = $("doctrine-review");
    if (state.panel !== "doctrine" || !$("compile-doctrine") || !target) return;
    const c = context(), job = activeReview(), r = role(), error = state.doctrineErrors.get(r.key);
    const allowed = c.allowedWrites.filter(field => supportedWrites(r).includes(field));
    $("scope-label").textContent = `Allowed writes · ${allowed.length}`;
    const issue = error?.issues?.[0], text = error && issueText(issue, error), compileNote = state.compileNotes.get(r.key);
    const structured = error?.reviewMode === "review";
    if (error) $("doctrine-authoring").open = true;
    showError($("intent-error"), !structured && (text || compileNote));
    showError($("structure-error"), structured && text);
    if (structured) $("structured-program").closest("details").open = true;
    $("doctrine-intent").toggleAttribute("aria-invalid", !!error && !structured);
    $("structured-program").toggleAttribute("aria-invalid", !!structured);
    const blocked = [disconnected(), busyReason(), validateDraft() && "Fix the draft validation error first."];
    unavailable($("compile-doctrine"), ...blocked, state.credential && !state.compileAvailable && "No compiler provider is configured. Review structured rows instead.",
      !c.intent.trim() && "Enter the role’s doctrine intent.",
      !allowed.length && "Choose the fields the compiler may edit.", job?.status === "compiling" && "A compile is already running.");
    unavailable(document.querySelector('[data-action="review-structured"]'), disconnected(), busyReason(),
      job?.status === "compiling" && "Dismiss the running compile first.");
    $("compile-doctrine").textContent = job?.status === "ready" && job.mode === "compile" ? "Recompile" : "Compile";
    const renderKey = job?.renderKey ?? "current";
    if (target.dataset.rendered === renderKey) return;
    target.dataset.rendered = renderKey;
    if (job?.status === "compiling") {
      target.innerHTML = `<div class="work-row review-head"><strong id="compile-time" role="status">Compiling · ${job.elapsed || 0} s</strong>${button("Cancel compile", "dismiss-review")}</div>`;
    } else if (job?.status === "ready") {
      const { result, fixtures } = job, details = result.lowered?.program;
      target.innerHTML = `<div class="work-row review-head"><h3>Proposed doctrine</h3>${button("Dismiss", "dismiss-review")}</div>
        <div class="review-body">${printProgram(result.program, r.program)}</div>
        <details><summary>Authority and generated program</summary><pre class="review-raw">${esc(JSON.stringify({
          ...(result.lowered?.minimumRulesVersion ? { minimumRulesVersion: result.lowered.minimumRulesVersion } : {}),
          ...(result.lowered?.requiredCapabilities ? { requiredCapabilities: result.lowered.requiredCapabilities } : {}), ...details,
        }, null, 2))}</pre></details>
        ${result.dispatch?.length ? `<details><summary>Prepared dispatch</summary><pre class="review-raw">${esc(JSON.stringify(result.dispatch, null, 2))}</pre></details>` : ""}
        <div class="work-row doctrine-actions">${button("Edit rows", "edit-proposal")}${button(job.running ? "Running fixtures…" : "Run fixtures", "run-fixtures")}
        <output id="fixture-summary" role="status"></output>${button("Accept doctrine", "accept", 'class="confirm-action"')}</div>
        ${fixtures ? `<div class="fixture-results">${fixtureRows(job)}</div>` : ""}`;
      unavailable(target.querySelector('[data-action="run-fixtures"]'), job.running && "The fixtures are already running.", job.accepting && "Accepting the proposal.");
      updateFixtureReview(job);
    } else {
      target.innerHTML = `<div class="work-row review-head"><h3>Current doctrine</h3></div>${printProgram(r.program)}`;
    }
  }
  let reviewSerial = 0;
  const markReview = job => {
    job.renderKey = String(++reviewSerial); refreshReview(); refreshSave();
    state.moveSelection = true; placeSelection();
  };
  function failReview(key, error, reviewMode) {
    cancelReview(key); state.doctrineErrors.set(key, {
      code: error?.code, issues: error?.issues, message: error?.message || error?.error, reviewMode,
    });
    refreshReview(); refreshSave();
    state.moveSelection = true; placeSelection();
  }
  async function startReview(mode) {
    const r = role(), c = context(), key = r.key;
    state.compileNotes.delete(key);
    cancelReview(key);
    const call = new AbortController();
    if (!state.roleDraftIds.has(key)) state.roleDraftIds.set(key, crypto.randomUUID());
    const draft = { draftId: state.roleDraftIds.get(key), draftRevision: state.revision, roleKey: key, bundle: clone(state.bundle) };
    if (mode === "review") {
      try {
        const p = Schema.parseJSON($("structured-program").value);
        Schema.validateProgram(p); draft.bundle.roles.find(role => role.key === r.key).program = p;
      } catch (error) { failReview(key, diagnostic(`${rolePath()}.program`, issueText(error.issues?.[0], error)), mode); return; }
    }
    const job = { status: "compiling", draft, call, mode, elapsed: 0 };
    state.reviews.set(key, job); markReview(job);
    const start = performance.now();
    const updateTime = () => {
      job.elapsed = Math.floor((performance.now() - start) / 1000);
      if (activeReview() === job && $("compile-time")) $("compile-time").textContent = `Compiling · ${job.elapsed} s`;
    };
    const timer = mode === "compile" ? setInterval(updateTime, 1000) : null;
    try {
      const input = mode === "compile" ? { ...draft, intent: c.intent, allowedWrites: c.allowedWrites.filter(field => supportedWrites(r).includes(field)) } : draft;
      let result = await api(`/${mode}`, { body: input });
      job.id = result.jobId;
      if (!reviewCurrent(job)) { stopCompile(job); return; }
      while (result.status === "compiling" && reviewCurrent(job)) {
        await new Promise(resolve => setTimeout(resolve, 220));
        if (!reviewCurrent(job)) return;
        result = await api("/review", { query: { jobId: result.jobId }, signal: call.signal });
      }
      if (!reviewCurrent(job)) return;
      if (result.status === "failed") throw result.error;
      if (!result.program) result = await api("/review", { query: { jobId: result.jobId }, signal: call.signal });
      if (!reviewCurrent(job)) return;
      const authoring = activeReview() === job && $("doctrine-authoring");
      const focus = authoring?.contains?.(document.activeElement);
      job.status = "ready"; job.result = result; markReview(job);
      if (authoring) authoring.open = false;
      if (focus) document.querySelector('[data-action="run-fixtures"]')?.focus({ preventScroll: true });
    } catch (error) { if (reviewCurrent(job)) failReview(key, error, mode); }
    finally { clearInterval(timer); }
  }
  async function runFixtures() {
    const job = activeReview(), { jobId, fixtures } = job.result;
    job.running = true; markReview(job);
    try {
      const results = await Promise.all(fixtures.map(async name => [name,
        (await api("/review", { query: { jobId, fixture: name }, signal: job.call.signal })).fixture]));
      if (!reviewCurrent(job)) return;
      job.running = false; job.fixtures = Object.fromEntries(results); markReview(job);
      if (activeReview() === job && document.activeElement === document.body && state.panel === "doctrine")
        document.querySelector("[data-expect]")?.focus({ preventScroll: true });
    } catch (error) { if (reviewCurrent(job)) failReview(job.draft.roleKey, error, job.mode); }
  }
  async function acceptReview() {
    const job = activeReview(), { jobId, resultRevision } = job.result;
    if (!job.fixtures || job.result.fixtures.some(name => fixtureVerdict(job, name) !== "pass")) return;
    job.accepting = true; markReview(job);
    try {
      const result = await api("/accept", { body: { ...job.draft, jobId, resultRevision }, signal: job.call.signal });
      if (!reviewCurrent(job)) return;
      const accepted = result.bundle.roles.find(r => r.key === job.draft.roleKey);
      state.bundle.roles.find(r => r.key === job.draft.roleKey).program = accepted.program;
      edited();
      if (state.panel === "doctrine") renderDoctrine($("selection-editor")); refreshSave();
      gestureStatus("Doctrine accepted into the draft. Save revision to keep it.");
    } catch (error) { if (reviewCurrent(job)) failReview(job.draft.roleKey, error, job.mode); }
  }
  function showComposition(show) {
    $("composition").hidden = !show; $("composition-toggle").setAttribute("aria-expanded", String(show));
    if (show) renderComposition();
    state.moveSelection = true; placeSelection();
    (show ? $("member-source") : $("composition-toggle")).focus({ preventScroll: true });
  }
  function setPanel(panel) {
    const same = state.panel === panel;
    state.panel = same ? "" : panel;
    state.moveSelection = true;
    renderSelection(); refreshSave(); placeSelection();
    if (!same) {
      if (panel === "doctrine") ($("doctrine-authoring").open ? $("doctrine-intent") : $("doctrine-authoring").querySelector("summary")).focus({ preventScroll: true });
      if (panel === "precision") $("selection-editor").querySelector("input").focus({ preventScroll: true });
    }
  }
  function startGesture(key, mode, e) {
    if (state.gesture) finishGesture(false);
    select(key);
    const s = slot();
    state.gesture = { key, mode, preview: { ...s }, moved: false,
      ...(e ? { pointerId: e.pointerId, x: e.clientX, y: e.clientY } : {}) };
    if (mode === "keyboard") {
      gestureStatus(`Picked up ${member() ? slotName(member()) : key}. ${measureLabel(s)}.`);
      marker(key).dataset.moving = "";
    }
  }
  function moveGesture(forwardKm, lateralKm) {
    const g = state.gesture;
    Object.assign(g.preview, { forwardKm: clamp(forwardKm, -100000, 100000), lateralKm: clamp(lateralKm, -100000, 100000) });
    const first = !g.moved;
    g.moved = true;
    renderPlot(); if (first) refreshSave();
    showCoordinate(g.preview);
    if (g.mode === "keyboard") gestureStatus($("selection-coordinate").textContent);
  }
  function finishGesture(commit) {
    const g = state.gesture;
    if (!g) return;
    state.gesture = null;
    const el = marker(g.key);
    if (g.mode === "pointer" && el?.hasPointerCapture(g.pointerId)) el.releasePointerCapture(g.pointerId);
    if (commit && g.moved) {
      Object.assign(slot(), g.preview); edited();
      state.moveSelection = true;
      gestureStatus(`Placed ${member() ? slotName(member()) : g.key}. ${measureLabel(slot())}.`);
    } else if (g.moved || g.mode === "keyboard") gestureStatus(`Cancelled move for ${member() ? slotName(member()) : g.key}.`, true);
    renderPlot(); renderSelection(); refreshSave(); placeSelection();
  }
  const markers = $("markers");
  markers.addEventListener("pointerdown", e => {
    if (!e.target.closest(".slot") || e.button !== 0 || !e.isPrimary) return;
    const hits = [...new Set(document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest(".slot")).filter(Boolean))];
    const i = hits.findIndex(el => el.dataset.slot === state.selection);
    const el = hits[(i + 1) % hits.length];
    el.focus({ preventScroll: true });
    if (el.dataset.slot === "@lead") select("@lead");
    else { startGesture(el.dataset.slot, "pointer", e); el.setPointerCapture(e.pointerId); }
  });
  markers.addEventListener("pointermove", e => {
    const g = state.gesture;
    if (g?.mode !== "pointer" || g.pointerId !== e.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y, s = slot(), scale = state.view.scale;
    if (g.moved || Math.hypot(dx, dy) >= 3)
      moveGesture(s.forwardKm - Math.round(dy / scale), s.lateralKm + Math.round(dx / scale));
  });
  markers.addEventListener("pointerup", e => {
    if (state.gesture?.pointerId === e.pointerId) finishGesture(true);
  });
  for (const type of ["pointercancel", "lostpointercapture"]) markers.addEventListener(type, e => {
    if (state.gesture?.pointerId === e.pointerId) finishGesture(false);
  });
  markers.addEventListener("click", e => {
    const el = e.target.closest(".slot"); if (el && !e.detail) select(el.dataset.slot);
  });
  markers.addEventListener("keydown", e => {
    const el = e.target.closest(".slot"), key = el?.dataset.slot;
    if (!key || key === "@lead") return;
    const g = state.gesture;
    if (e.key === " ") {
      e.preventDefault(); if (!e.repeat && (!g || g.key !== key)) startGesture(key, "keyboard");
    } else if (g?.key === key && g.mode === "keyboard") {
      if (e.key === "Enter") { e.preventDefault(); finishGesture(true); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finishGesture(false); }
      const step = Math.max(1, Math.round(state.view.tick / 20)) * (e.shiftKey ? 10 : 1);
      const arrows = { ArrowUp: [step, 0], ArrowDown: [-step, 0], ArrowRight: [0, step], ArrowLeft: [0, -step] };
      if (arrows[e.key]) {
        e.preventDefault();
        const [forward, lateral] = arrows[e.key]; moveGesture(g.preview.forwardKm + forward, g.preview.lateralKm + lateral);
      }
    }
  });
  markers.addEventListener("focusout", () => {
    if (state.gesture?.mode === "keyboard") finishGesture(false);
  });
  const plot = $("plot");
  let pan, suppressMapClick = false;
  function moveView(x, y, scale = state.view.scale) {
    const v = state.view;
    Object.assign(v, { x: clamp(x, -v.width * 4, v.width * 5), y: clamp(y, -v.height * 4, v.height * 5), scale, tick: gridStep(scale) });
    state.moveSelection = true;
    renderPlot(); placeSelection();
  }
  function zoom(x, y, factor) {
    const v = state.view, scale = clamp(v.scale * factor, .0005, 55), ratio = scale / v.scale;
    moveView(x + (v.x - x) * ratio, y + (v.y - y) * ratio, scale);
  }
  plot.addEventListener("wheel", e => {
    if (state.gesture || pan) return;
    e.preventDefault(); zoom(e.clientX, e.clientY, UI.wheelFactor(e));
  }, { passive: false });
  plot.addEventListener("keydown", e => {
    if (e.target !== plot) return;
    const v = state.view, steps = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
    if (steps[e.key]) { e.preventDefault(); moveView(v.x + steps[e.key][0], v.y + steps[e.key][1]); }
    else if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault(); zoom(v.width / 2, v.height / 2, e.key === "-" ? .8 : 1.25);
    } else if (e.key === "Home") { e.preventDefault(); $("fit-plot").click(); }
  });
  plot.addEventListener("pointerdown", e => {
    if (e.target.closest(".slot") || e.button !== 0 || !e.isPrimary || state.gesture) return;
    suppressMapClick = false;
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY, originX: state.view.x, originY: state.view.y };
    plot.setPointerCapture(e.pointerId);
  });
  plot.addEventListener("pointermove", e => {
    if (pan?.id !== e.pointerId) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!suppressMapClick && Math.hypot(dx, dy) < 3) return;
    suppressMapClick = true; plot.dataset.panning = "";
    moveView(pan.originX + dx, pan.originY + dy);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) plot.addEventListener(type, e => {
    if (pan?.id === e.pointerId) { pan = null; delete plot.dataset.panning; }
  });
  plot.addEventListener("click", e => {
    if (e.target.closest(".slot") || suppressMapClick) return;
    finishGesture(false); select(null);
  });
  $("variants").addEventListener("click", e => {
    const el = e.target.closest("[data-variant]"); if (el) switchVariant(el.dataset.variant, true);
  });
  $("variants").addEventListener("keydown", e => {
    const forms = node().formations, index = forms.findIndex(f => f.key === state.variant);
    const to = { ArrowLeft: (index + forms.length - 1) % forms.length, ArrowRight: (index + 1) % forms.length, Home: 0, End: forms.length - 1 };
    if (to[e.key] !== undefined) { e.preventDefault(); switchVariant(forms[to[e.key]].key, true); }
  });
  function addVariant() {
    finishGesture(false);
    const f = clone(formation()), n = node();
    f.key = uniq(n.formations, "variant"); f.label = `Variant ${n.formations.length + 1}`;
    recordStructure(); n.formations.push(f); state.variant = f.key; edited({ structural: true });
    $("formation-settings").hidden = false; $("formation-precision").setAttribute("aria-expanded", "true");
    render({ fit: true });
    $("formation-settings").querySelector("[data-field]").focus({ preventScroll: true });
  }
  function resolveField(path) {
    const parts = path.slice(2).split(/\.|\[|\]/).filter(Boolean);
    const key = parts.pop(), parent = parts.reduce((obj, k) => obj[k], state.bundle);
    return { key, parent };
  }
  function changeField(input) {
    const path = input.dataset.field, { parent, key } = resolveField(path), f = formation();
    const next = input.type === "number" ? input.valueAsNumber : input.type === "checkbox" ? input.checked : input.value;
    if (Object.is(parent[key], next)) return;
    if (parent === f.frame && key === "kind") f.frame = defaultFrame(next);
    else if (parent === f.zone && key === "kind") {
      f.zone = next === "disc" ? { kind: "disc", radiusKm: Math.max(f.zone.halfLateralKm || 1000, f.zone.halfForwardKm || 1000) } :
        { kind: "box", halfForwardKm: f.zone.radiusKm || 1000, halfLateralKm: f.zone.radiusKm || 1000 };
    } else if (key === "label" && parent === member() && !next.trim()) delete parent[key];
    else parent[key] = next;
    const currentNode = node();
    const metadata = key !== "label" ? false : bundle => {
      const byKey = list => list?.find(item => item.key === parent.key);
      const snapshotNode = bundle.nodes.find(n => n.key === currentNode.key);
      const owner = state.bundle.roles.includes(parent) ? byKey(bundle.roles) :
        currentNode.members.includes(parent) ? byKey(snapshotNode?.members) : byKey(snapshotNode?.formations);
      if (owner) {
        if (parent.label === undefined) delete owner.label;
        else owner.label = parent.label;
      }
    };
    edited({ metadata });
    if (node().formations.includes(parent) || key === "label") {
      renderHeader(); renderPlot(); if (role()) $("selection-title").textContent = selectionTitle();
      if (state.panel === "kit") kitEditor.querySelector(".role-usage").textContent = usageLabel(role());
      renderComposition();
    } else if (key === "kind") renderFormationSettings();
    if (path.startsWith(formationPath())) {
      if (path.includes(".zone") || path.includes(".slots")) {
        const s = slot(), p = s && point(s.forwardKm, s.lateralKm);
        if (path.includes(".zone") || (p && (p.x < 36 || p.y < 36 || p.x > state.view.width - 36 || p.y > state.view.height - 36))) fit();
      }
      renderPlot();
      if (slot()) showCoordinate(slot());
    }
    refreshSave(); placeSelection();
    if (!input.isConnected) [...document.querySelectorAll("[data-field]")].find(el => el.dataset.field === path)?.focus({ preventScroll: true });
  }
  const commands = {
    parent: () => enterNode(),
    "default-variant": () => { recordStructure(); node().defaultFormation = state.variant; edited({ structural: true }); render(); },
    "remove-variant": () => {
      recordStructure();
      const n = node(); n.formations = n.formations.filter(f => f.key !== state.variant);
      forgetUnplaced(); edited({ structural: true }); switchVariant(n.defaultFormation);
    },
    "add-orbit": () => {
      const bodyInput = node().formations.find(f => f.frame.kind === "bodyNormal")?.frame.bodyInput;
      if (!bodyInput) return;
      node().choose.push({ when: { kind: "lowOrbit", bodyInput, enterAltitudeKm: 60, exitAltitudeKm: 90 }, formation: state.variant, dwellSeconds: 10 });
      edited(); renderFormationSettings(); refreshSave(); $("formation-settings").querySelector(".orbit-rule:last-child select")?.focus({ preventScroll: true });
    },
    "remove-orbit": el => { node().choose.splice(Number(el.dataset.index), 1); edited(); renderFormationSettings(); refreshSave(); },
    "select-member": el => select(el.dataset.member, { focus: true }),
    "place-existing": el => addMember(`member:${el.dataset.member}`),
    "duplicate-slot": () => {
      const { part } = member();
      if (!addMember(`${part.kind}:${part[part.kind]}`, null, true))
        showError($("selection-error"), issueText(state.compositionError?.issues[0], state.compositionError));
    },
    "remove-slot": () => {
      const label = slotName(member());
      recordStructure(label);
      const s = slot(); formation().slots = formation().slots.filter(row => row !== s);
      forgetUnplaced(); state.selection = null; state.panel = ""; edited({ structural: true }); render({ fit: true }); marker("@lead")?.focus();
      gestureStatus(`Removed ${label} · Undo (⌘Z / Ctrl+Z)`, true, true);
    },
    "kit-kind": el => {
      state.kitKind = el.dataset.kind; renderKit($("selection-editor"), role()); refreshSave(); $("module-count").focus({ preventScroll: true });
    },
    "kit-add": el => adjustKit(el.dataset.kind, 1, el.id),
    "kit-increment": el => adjustKit(state.kitKind, 1, el.id),
    "kit-decrement": el => adjustKit(state.kitKind, -1, el.id),
    "library-row": el => {
      state.library.selected = state.library.rows.find(r => r.id === el.dataset.id);
      $("fork-controls").hidden = true;
      showError($("library-error")); renderLibrary(); $("library-revision").focus({ preventScroll: true });
    },
    "review-structured": () => startReview("review"),
    "edit-proposal": () => {
      const c = context(true); c.structured = JSON.stringify(activeReview().result.program, null, 2);
      edited(); $("doctrine-authoring").open = $("structured-program").closest("details").open = true;
      $("structured-program").value = c.structured; $("structured-program").focus(); refreshSave();
    },
    "dismiss-review": () => {
      cancelReview(); refreshReview(); refreshSave();
      $("doctrine-authoring").open = true; $("compile-doctrine").focus({ preventScroll: true });
    },
    "run-fixtures": runFixtures,
    accept: acceptReview,
  };
  document.addEventListener("click", () => gestureStatus(""), true);
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-action]");
    if (el) commands[el.dataset.action]?.(el);
  });
  document.addEventListener("change", e => {
    const el = e.target;
    if (el.matches("[data-field]")) changeField(el);
    else if (el.matches("[data-verb]")) {
      const verbs = member().link.verbs;
      member().link.verbs = el.checked ? [...verbs, el.dataset.verb] : verbs.filter(v => v !== el.dataset.verb);
      edited(); refreshSave();
    } else if (el.matches("[data-write]")) {
      const c = context(true), field = el.dataset.write;
      c.allowedWrites = el.checked ? [...c.allowedWrites, field] : c.allowedWrites.filter(name => name !== field);
      edited(); refreshSave();
    } else if (el.id === "member-source") { state.memberSource = el.value; updateAddReasons(); }
    else if (el.id === "module-count") editKitCount(el, true);
    else if (el.id === "import-file") { clearImportError(); updateLibraryControls(); }
    else if (el.matches("[data-verdict]")) {
      const job = activeReview();
      if (!job.expected?.[el.dataset.verdict]?.trim()) { el.value = ""; return; }
      (job.verdicts ||= {})[el.dataset.verdict] = el.value;
      updateFixtureReview(job);
    }
  });
  document.addEventListener("input", e => {
    gestureStatus("");
    const el = e.target;
    if (el.id === "module-count") editKitCount(el);
    else if (el.id === "pattern-title") {
      state.bundle.title = el.value;
      edited({ metadata: bundle => { bundle.title = el.value; } }); refreshSave();
    }
    else if (el.id === "doctrine-intent" || el.id === "structured-program") {
      context(true)[el.id === "doctrine-intent" ? "intent" : "structured"] = el.value;
      edited({ intentChanged: el.id === "doctrine-intent" }); refreshSave();
    } else if (el.matches("[data-expect]")) {
      const job = activeReview(), name = el.dataset.expect;
      (job.expected ||= {})[name] = el.value;
      (job.verdicts ||= {})[name] = "";
      document.querySelector(`[data-verdict="${name}"]`).value = "";
      updateFixtureReview(job);
    } else if (el.id === "library-revision") {
      if (state.library.selected) state.library.selected.picked = el.value; updateLibraryControls();
    } else if (el.id === "fork-title") updateLibraryControls();
  });
  $("new-pattern").onclick = async () => { if (!state.busy && await mayReplace()) { setDraft(); $("pattern-title").focus(); } };
  $("fit-plot").onclick = () => { finishGesture(false); fit(); renderPlot(); placeSelection(); };
  $("undo-structure").onclick = () => traverseHistory(state.undo, state.redo);
  $("redo-structure").onclick = () => traverseHistory(state.redo, state.undo);
  $("add-variant").onclick = addVariant;
  $("selection-close").onclick = () => { const key = state.selection; select(null); marker(key)?.focus(); };
  $("slot-precision").onclick = () => setPanel("precision");
  $("show-kit").onclick = () => setPanel("kit");
  $("show-doctrine").onclick = () => setPanel("doctrine");
  $("edit-child").onclick = () => enterNode(member().part.node);
  $("selection-editor").addEventListener("click", e => { if (e.target.id === "compile-doctrine") void startReview("compile"); });
  $("formation-precision").onclick = () => {
    const el = $("formation-settings"); el.hidden = !el.hidden; $("formation-precision").setAttribute("aria-expanded", String(!el.hidden));
    state.moveSelection = true;
    renderPlot(); renderFormationSettings(); refreshSave(); placeSelection();
    if (!el.hidden) {
      el.querySelector("input").focus({ preventScroll: true });
      document.dispatchEvent(new Event("tactical-dismiss-tooltip"));
    }
  };
  $("composition-toggle").onclick = () => {
    if (!$("library").hidden) { state.library.child = false; showLibrary(false); }
    showComposition($("composition").hidden);
  };
  $("composition-close").onclick = () => showComposition(false);
  $("add-member").onsubmit = e => {
    e.preventDefault();
    if ($("place-member").getAttribute("aria-disabled") === "true") return;
    const source = state.memberSource || "";
    if (source === "saved") showLibrary(true, true); else addMember(source);
  };
  $("library-toggle").onclick = () => showLibrary($("library").hidden);
  $("library-close").onclick = () => showLibrary(false);
  $("connect").onsubmit = async e => {
    e.preventDefault();
    const input = $("capability"), credential = input.value.trim(), submit = $("connect").querySelector("button");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(credential)) {
      showError($("library-error"), "Enter the 32–128 character workshop capability from the host.");
      input.setAttribute("aria-invalid", "true"); input.focus(); return;
    }
    input.removeAttribute("aria-invalid"); showError($("library-error"));
    unavailable(submit, "Connecting to this private library.");
    const ok = await listLibrary(0, credential);
    unavailable(submit);
    if (ok) { input.value = ""; $("library-refresh").focus({ preventScroll: true }); refreshReview(); }
    else { input.setAttribute("aria-invalid", "true"); input.focus({ preventScroll: true }); }
  };
  $("library-refresh").onclick = () => listLibrary(state.library.page);
  $("library-previous").onclick = () => listLibrary(state.library.page - 1);
  $("library-next").onclick = () => listLibrary(state.library.page + 1);
  $("revision-form").onsubmit = e => { e.preventDefault(); void operateRevision("open"); };
  $("fork-revision").onclick = () => {
    $("fork-controls").hidden = !$("fork-controls").hidden;
    if (!$("fork-controls").hidden) {
      $("fork-title").value = forkTitle(state.library.selected.title);
      updateLibraryControls(); $("fork-title").focus(); $("fork-title").select();
    }
  };
  $("confirm-fork").onclick = () => operateRevision("fork");
  $("fork-title").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); if ($("confirm-fork").getAttribute("aria-disabled") !== "true") operateRevision("fork"); }
  });
  $("export-revision").onclick = () => operateRevision("export");
  $("use-child").onclick = () => operateRevision("child");
  $("pick-import-file").onclick = () => $("import-file").click();
  $("import-toggle").onclick = () => {
    $("import-form").hidden = !$("import-form").hidden;
    if (!$("import-form").hidden) clearImportError();
    $("import-toggle").setAttribute("aria-expanded", String(!$("import-form").hidden));
    state.moveSelection = true; placeSelection();
    if (!$("import-form").hidden) $("pick-import-file").focus({ preventScroll: true });
  };
  function closeImportForm() {
    $("import-file").value = "";
    $("import-form").hidden = true; $("import-toggle").setAttribute("aria-expanded", "false");
  }
  function jsonValueAt(raw, path) {
    // Find the last value at this path, as JSON.parse does for repeated keys.
    const tokens = /\s*("(?:\\[\s\S]|[^"\\])*"|[-\d][\d.eE+-]*|true|false|null|[{}\[\],:])/gy;
    const next = () => tokens.exec(raw);
    let value = next();
    for (const key of path) {
      const object = typeof key === "string", close = object ? "}" : "]";
      if (value?.[1] !== (object ? "{" : "[")) return null;
      let candidate, i = 0;
      while ((value = next()) && value[1] !== close) {
        const match = object ? JSON.parse(value[1]) === key : i++ === key;
        if (object) { next(); value = next(); }
        if (match) candidate = value;
        let depth = Number(value[1] === "{" || value[1] === "[");
        while (depth) {
          const token = next()[1];
          depth += Number(token === "{" || token === "[") - Number(token === "}" || token === "]");
        }
        if (next()?.[1] !== ",") break;
      }
      if (!candidate) return null;
      value = candidate; tokens.lastIndex = value.index + value[0].length;
    }
    const end = tokens.lastIndex;
    return { start: end - value[1].length, end };
  }
  function importIssue(bundle, error, raw) {
    const issue = error.issues?.[0], path = issue?.path;
    const kit = /^\$\.roles\[(\d+)\]\.kit(?:\[(\d+)\](\.count)?|$)/.exec(path);
    if (kit) {
      const index = Number(kit[1]), r = bundle?.roles?.[index];
      const label = typeof r?.label === "string" ? r.label.slice(0, 60) : "";
      const subject = `Role ${index + 1}${label ? ` (${label})` : ""}`;
      if (r?.kit == null) return { text: `${subject} has no kit. Add its module kinds and counts.` };
      if (Array.isArray(r.kit)) {
        const row = kit[3] ? Number(kit[2]) : !kit[2] && issue.bound === kitMaximum ?
          r.kit.reduce((largest, k, i) => k.count > r.kit[largest].count ? i : largest, 0) : -1;
        const module = r.kit[row];
        const rest = r.kit.filter((_, i) => i !== row);
        if (typeof module?.count === "number" && Schema.KINDS.includes(module.kind) &&
          rest.every(k => Number.isInteger(k?.count) && k.count >= 0)) {
          const other = rest.reduce((sum, k) => sum + k.count, 0), max = Math.max(0, kitMaximum - other);
          const range = jsonValueAt(raw, ["roles", index, "kit", row, "count"]);
          const entered = range ? raw.slice(range.start, range.end).slice(0, 40) : module.count;
          return { range, text: `${label || subject} · ${UI.glyphs[module.kind][0]}: ${entered} entered; ` +
            `0–${max} allowed (${UI.kitCountBound(kitMaximum, other)}). Remove the entry for zero.` };
        }
      }
      return { text: `${subject} has an invalid kit. ${issueText(issue, error)}` };
    }
    return { text: `${path && path !== "$" ? `${path}: ` : ""}${issueText(issue, error)}` };
  }
  function editableImport(bundle, error) {
    if (error.issues?.[0]?.path !== "$.title" || typeof bundle?.title !== "string") return false;
    try { Schema.validate({ ...bundle, title: "Untitled pattern" }); return true; }
    catch { return false; }
  }
  function openImportedDraft(bundle) {
    closeImportForm();
    setDraft(null, bundle); showLibrary(false);
    $("pattern-title").focus();
  }
  let repairSource = null;
  const repairEdited = () => repairSource !== null && $("repair-json").value !== repairSource;
  function scrollRepairSelection(editor, { start, end }) {
    const style = getComputedStyle(editor), mirror = document.createElement("div"), selected = document.createElement("span");
    // Textarea selection APIs don't scroll into view; measure the same wrapped line in a hidden mirror.
    Object.assign(mirror.style, {
      position: "fixed", left: "-10000px", top: "0", visibility: "hidden", font: style.font,
      whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, tabSize: style.tabSize,
      width: `${editor.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`,
    });
    selected.textContent = editor.value.slice(start, end);
    mirror.append(editor.value.slice(0, start), selected, editor.value.slice(end));
    document.body.append(mirror);
    editor.scrollTop = Math.max(0, selected.offsetTop - editor.clientHeight / 3);
    mirror.remove();
  }
  function showRepairIssue(bundle, error) {
    const editor = $("repair-json"), { text, range } = importIssue(bundle, error, editor.value);
    showError($("repair-error"), text);
    if (!range) return;
    editor.focus();
    editor.setSelectionRange(range.start, range.end);
    scrollRepairSelection(editor, range);
  }
  function repairImport(raw, bundle, error) {
    if (editableImport(bundle, error)) { openImportedDraft(bundle); return; }
    const editor = $("repair-json");
    editor.value = raw; repairSource = editor.value; editor.setSelectionRange(0, 0);
    $("import-repair").showModal();
    editor.focus(); editor.scrollTop = 0;
    showRepairIssue(bundle, error);
  }
  $("cancel-repair").onclick = () => { repairSource = null; $("import-repair").close(); };
  $("import-repair").addEventListener("cancel", e => { if (repairEdited()) e.preventDefault(); });
  $("import-repair").addEventListener("close", () => {
    repairSource = null; $("repair-json").value = ""; showError($("repair-error"));
    if (!$("library").hidden) $("pick-import-file").focus({ preventScroll: true });
  });
  $("repair-form").onsubmit = e => {
    e.preventDefault();
    let bundle;
    try { bundle = Schema.parseJSON($("repair-json").value); Schema.validate(bundle); }
    catch (error) {
      if (!editableImport(bundle, error)) { showRepairIssue(bundle, error); return; }
    }
    repairSource = null;
    $("import-repair").close();
    openImportedDraft(bundle);
  };
  $("import-form").onsubmit = e => {
    e.preventDefault();
    const file = $("import-file").files[0];
    if (!file) return;
    $("library-status").textContent = "";
    gestureStatus("");
    void libraryOperation(async () => {
      if (file.size > Schema.MAX_BYTES) throw diagnostic("$", "The portable file exceeds 64 KiB.");
      let raw;
      try { raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw diagnostic("$", "Choose a UTF-8 encoded JSON file."); }
      let bundle, invalid;
      try { bundle = Schema.parseJSON(raw); Schema.validate(bundle); }
      catch (error) { invalid = error; }
      if (!await mayReplace()) return;
      if (invalid) { repairImport(raw, bundle, invalid); return; }
      const draft = identity();
      const result = await api("/import", { raw });
      closeImportForm();
      await listLibrary(0); pickRecord(result);
      const record = await api("/get", { query: { id: result.id, revision: result.revision } });
      if (draft !== identity()) throw diagnostic("$", "Imported to the library. Your current draft changed, so it remains open.");
      setDraft(record);
      showLibrary(false);
      if (result.sameTitle) gestureStatus("Imported as a separate copy · Same title", false, true);
      else gestureStatus(`Imported ${result.title} · r${result.revision}.`, true);
      $("pattern-title").focus();
    }, $("import-error"));
  };
  $("save").onclick = () => save();
  $("save-fork").onclick = () => save(true);
  $("load-head").onclick = () => libraryOperation(async () => {
    try {
      if (await loadRevision({ id: state.record.id, revision: state.conflict })) $("pattern-title").focus();
    } catch (error) { state.operationError = error; }
  }, $("draft-error"));
  $("workshopHelp").onclick = () => $("help").showModal();
  for (const [id, glyph] of [["workshopHelp", "help"], ["new-pattern", "plus"], ["add-variant", "duplicate"], ["fit-plot", "fit"],
    ["undo-structure", "undo"], ["redo-structure", "redo"],
    ["library-close", "close"], ["library-refresh", "refresh"], ["composition-close", "close"], ["selection-close", "close"], ["slot-precision", "precision"]])
    UI.instrumentButton($(id), glyph, $(id).getAttribute("aria-label"));
  $("fit-plot").dataset.tip = "Fit formation (Home). Wheel to zoom, drag empty space to pan.";
  UI.installHelp();
  UI.guardAvailability($("workshop"), el => {
    if (el.id !== "save" && el.id !== "save-fork") return;
    announceKit(el.getAttribute("aria-description"));
    if (!state.busy) reviewCountEdits().issues[0]?.editor();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Tab" && e.target.id === "module-count" && e.target.checkValidity() && countEdits.has(countKey(state.kitKind))) {
      e.preventDefault();
      editKitCount(e.target, true);
      UI.countCommitFocus($("module-count"), e.shiftKey,
        kitEditor.querySelector('[data-module-source="kit"][tabindex="0"]') || $("kit-refund"));
      return;
    }
    if (["Enter", "Escape"].includes(e.key) && e.target.id === "module-count") {
      e.preventDefault(); editKitCount(e.target, true, e.key === "Escape"); return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z" &&
      (!e.target.closest("input,textarea,select,dialog,[contenteditable]") ||
       e.target.id === "module-count" && !countEdits.has(countKey(state.kitKind)))) {
      e.preventDefault(); (e.shiftKey ? $("redo-structure") : $("undo-structure")).click(); return;
    }
    if (e.key !== "Escape" || e.defaultPrevented || e.target.closest("dialog")) return;
    if (state.gesture) { e.preventDefault(); finishGesture(false); }
    else if (!$("library").hidden) showLibrary(false);
    else if (!$("composition").hidden) showComposition(false);
    else if (!$("formation-settings").hidden && (e.target.closest("#formation-note, #formation-settings") || !state.panel)) {
      $("formation-precision").click(); $("formation-precision").focus();
    }
    else if (state.panel) { const panel = state.panel; setPanel(panel); $(panel === "precision" ? "slot-precision" : `show-${panel}`).focus(); }
    else if (state.selection) { const key = state.selection; select(null); marker(key)?.focus(); }
  });
  window.addEventListener("resize", () => { finishGesture(false); fit(); renderPlot(); placeSelection(); });
  window.addEventListener("beforeunload", e => {
    if (state.dirty || state.reviews.size || countEdits.size || repairEdited()) { e.preventDefault(); e.returnValue = ""; }
  });
  setDraft();
  $("test-in-skirmish").onclick = () => {
    if ($("test-in-skirmish").getAttribute("aria-disabled") === "true") return;
    sessionStorage.setItem("cbeams-pattern-test-library", state.credential);
    location.assign(`${basePath}/system.html?${new URLSearchParams({ pattern: state.record.id, revision: state.record.revision, formation: state.variant })}`);
  };
  void connectLocal();
})();
