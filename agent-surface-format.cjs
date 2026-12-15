"use strict";
const { isDeepStrictEqual: equal } = require("node:util");
const { cloneJSON } = require("./json-snapshot.js");
function assumptionCode(text) {
  const kind = /constant.velocity|\bCV\b/i.test(text) ? "cv" : /uncontested|capture|excavat/i.test(text) ? "capture" :
    /public|surface|bod(?:y|ies)/i.test(text) ? "geometry" : "forecast";
  return `${kind}-${require("node:crypto").createHash("sha256").update(text).digest("hex").slice(0, 10)}`;
}
function assumptionCatalogue(value) {
  const records = new Map();
  function visit(v, assumption = false) {
    if (typeof v === "string" && assumption) records.set(assumptionCode(v), v);
    if (!v || typeof v !== "object") return;
    for (const [key, child] of Object.entries(v)) visit(child, assumption || /^assumptions?$/.test(key));
  }
  visit(value);
  return [...records].map(([code, text]) => ({ code, text }));
}
function table(rows) {
  if (!rows.length) return { columns: [], rows: [] };
  const columns = [...new Set(rows.flatMap(Object.keys))], absent = [];
  const values = rows.map((row, i) => {
    const missing = columns.flatMap((key, j) => Object.hasOwn(row, key) ? [] : [j]);
    if (missing.length) absent.push([i, missing]);
    return columns.map(key => row[key] ?? null);
  });
  return { columns, rows: values, ...(absent.length ? { absent, semantics: "absent lists missing column indexes; other nulls are explicit." } : {}) };
}
function situation(value) {
  const result = cloneJSON(value);
  function prune(v) {
    if (!v || typeof v !== "object") return;
    for (const [key, child] of Object.entries(v)) {
      if (key === "damage" && child?.window == null && !child?.hpLost && !child?.modulesDestroyed && !child?.destroyedShips?.length ||
          /omitted/i.test(key) && (child === 0 || child && typeof child === "object" &&
            Object.values(child).every(n => n === 0)) ||
          child && Array.isArray(child.rows) && !child.rows.length && !child.total && !child.omitted) {
        delete v[key]; continue;
      }
      prune(child);
      if (Array.isArray(child) && !child.length || child && !Array.isArray(child) &&
          typeof child === "object" && !Object.keys(child).length) delete v[key];
    }
  }
  prune(result);
  return result;
}
function validationWarnings(result, complete = false) {
  const review = result.review, ships = review?.ships || [], groups = new Map(), seen = new Set();
  for (const warning of [...result.warnings || [], ...review?.warnings || [],
    ...ships.flatMap(ship => (ship.warnings || []).map(w => ({ shipId: ship.shipId, ...w })))]) {
    const ids = warning.shipIds || [warning.shipId].filter(Boolean);
    for (const shipId of ids.length ? ids : [null]) {
      const { code, message, recovery, shipIds, shipId: originalId, correctiveCall, ...fields } = warning;
      const call = correctiveCall && (correctiveCall.arguments ? correctiveCall : {
        tool: correctiveCall.tool, arguments: Object.fromEntries(Object.entries(correctiveCall).filter(([key]) => key !== "tool")),
      });
      const row = { ...(shipId ? { shipId } : {}), ...fields, ...(call ? { correctiveCall: call } : {}) };
      const identity = JSON.stringify([code, message, recovery, row]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      if (!groups.has(code)) groups.set(code, { code, message, recovery, ships: [] });
      const group = groups.get(code);
      if (message !== group.message) row.message = message;
      if (recovery !== group.recovery) row.recovery = recovery;
      group.ships.push(row);
    }
  }
  result.warnings = [...groups.values()];
  if (review) {
    if (complete) {
      review.warnings = result.warnings;
      delete result.warnings;
      for (const ship of ships) ship.warnings = [...new Set((ship.warnings || []).map(w => w.code))];
      return;
    }
    delete review.warnings;
    if (review.coverage?.idle) review.coverage.idle = review.coverage.idle.map(row => typeof row === "string" ? row : row.shipId);
    review.ships = ships.filter(ship => ["blockers", "information", "sensorCues"].some(key => ship[key]?.length))
      .map(ship => Object.fromEntries(Object.entries(ship).filter(([key, child]) =>
        key === "shipId" || ["blockers", "information", "sensorCues"].includes(key) && child?.length)));
    if (!review.ships.length) delete review.ships;
    review.details = { tool: "read_draft", arguments: { draftId: result.draftId, facet: "validation" } };
    delete review.recovery;
    delete review.omittedHulls;
    delete review.commitOccurred;
  }
}
function validationView(result) {
  const review = result.review;
  if (equal(result.coverage, review.coverage)) delete result.coverage;
  if (equal(result.rollout, review.plan?.rollout)) delete result.rollout;
  if (result.commitment) {
    if (equal(result.continue, result.commitment.retainStanding)) delete result.continue;
    if (equal(result.hold, result.commitment.deliberateReserves)) delete result.hold;
    if (result.reconfigureCount === result.commitment.reconfigure?.length) delete result.reconfigureCount;
    if (result.commitment.next) { result.next = result.commitment.next; delete result.commitment.next; }
  }
  validationWarnings(result, true);
  // Each terminal row already carries the hull ID in review.terminalReadiness.
  for (const ship of review.ships)
    if (ship.terminalReadiness && review.terminalReadiness?.some(row => equal(row, ship.terminalReadiness)))
      delete ship.terminalReadiness;
  const legend = {};
  for (const [field, key] of [["effectiveOrders", "meaning"], ["stationCapture", "assumptions"], ["shieldTimeline", "basis"]]) {
    const values = review.ships.map(ship => ship[field]?.[key]).filter(v => v !== undefined);
    if (!values.length || !values.every(v => equal(v, values[0]))) continue;
    legend[field] = values[0];
    for (const ship of review.ships) if (ship[field]) delete ship[field][key];
  }
  if (Object.keys(legend).length) review.legend = legend;
  for (const ship of review.ships) if (Array.isArray(ship.effectiveOrders?.rows))
    ship.effectiveOrders.rows = groupedRows(ship.effectiveOrders.rows, "moduleId");
  const grouped = groupedRows(review.ships, "shipId");
  if (!Array.isArray(grouped) && !grouped.derive && Object.keys(grouped.constants).length) {
    review.shipDefaults = grouped.constants;
    review.ships = grouped.groups.flatMap(group => group.ids.map(shipId => ({ shipId, ...group.values })));
    (review.legend ||= {}).shipDefaults = "Deep-merge shipDefaults into each ships row; explicit values override.";
  }
  if (equal(result.validation, { hash: result.hash, snapshotId: result.snapshotId }))
    result.validation = { matchesDraft: true };
}
function groupedRows(rows, identity = "id") {
  if (rows.length < 2 || rows.some(row => !row || !Object.hasOwn(row, identity))) return rows;
  const record = value => value && typeof value === "object" && !Array.isArray(value);
  function common(records, root = false) {
    const shared = {};
    for (const key of Object.keys(records[0])) {
      if (root && key === identity || !records.every(row => Object.hasOwn(row, key))) continue;
      const values = records.map(row => row[key]);
      if (values.every(value => equal(value, values[0]))) shared[key] = values[0];
      else if (values.every(record)) {
        const nested = common(values);
        if (Object.keys(nested).length) shared[key] = nested;
      }
    }
    return shared;
  }
  function difference(row, shared) {
    return Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
      if (!Object.hasOwn(shared, key)) return [[key, value]];
      if (equal(value, shared[key])) return [];
      return [[key, difference(value, shared[key])]];
    }));
  }
  const constants = common(rows, true), groups = [];
  const pristine = rows.every(row => Number.isFinite(row.hp) && row.hp === row.maxHp);
  for (const row of rows) {
    const data = difference(Object.fromEntries(Object.entries(row).filter(([key]) =>
      key !== identity && !(pristine && key === "hp"))), constants);
    const previous = groups.at(-1);
    if (previous && equal(previous.values, data)) previous.ids.push(row[identity]);
    else groups.push({ ids: [row[identity]], values: data });
  }
  if (pristine) delete constants.hp;
  const result = { format: "exact-row-groups/1", identity,
    semantics: "Deep-merge constants and group values; expand ids in order. derive copies the named source field.",
    constants, ...(pristine ? { derive: { hp: "maxHp" } } : {}), groups };
  return JSON.stringify(result).length < JSON.stringify(rows).length ? result : rows;
}
function expandRows(value) {
  if (value?.format !== "exact-row-groups/1") return value;
  const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(key => [key,
    a[key] && b[key] && typeof a[key] === "object" && typeof b[key] === "object" && !Array.isArray(a[key]) ?
      merge(a[key], b[key]) : Object.hasOwn(b, key) ? b[key] : a[key]]));
  return value.groups.flatMap(group => group.ids.map(id => {
    const row = { [value.identity]: id, ...merge(value.constants, group.values) };
    for (const [key, source] of Object.entries(value.derive || {})) row[key] = row[source];
    return row;
  }));
}
function programs(value) {
  const counts = new Map(), pool = {}, addresses = new Map();
  const eligible = key => ["flight", "systems", "captain", "authored", "effective", "program", "orders", "condition"].includes(key);
  function count(v, key = "") {
    if (!v || typeof v !== "object" || ["input", "patch"].includes(key)) return;
    if (eligible(key)) {
      const text = JSON.stringify(v);
      if (text.length >= 96) counts.set(text, (counts.get(text) || 0) + 1);
    }
    for (const [k, child] of Object.entries(v)) count(child, k);
  }
  function visit(v, key = "") {
    if (!v || typeof v !== "object" || ["input", "patch"].includes(key)) return v;
    if (eligible(key)) {
      const text = JSON.stringify(v);
      if (counts.get(text) > 1) {
        let address = addresses.get(text);
        if (!address) {
          address = `program${addresses.size + 1}`;
          addresses.set(text, address); pool[address] = v;
        }
        return { sameAs: `sharedPrograms.${address}` };
      }
    }
    return Array.isArray(v) ? v.map(child => visit(child)) :
      Object.fromEntries(Object.entries(v).map(([k, child]) => [k, visit(child, k)]));
  }
  count(value);
  const result = visit(value);
  return addresses.size ? { ...result, sharedPrograms: pool } : result;
}
function expand(value) {
  const { sharedPrograms = {}, ...body } = value;
  function visit(v) {
    if (!v || typeof v !== "object") return v;
    if (v.shipDefaults && Array.isArray(v.ships)) {
      const { shipDefaults, ...rest } = v;
      return visit({ ...rest, ships: expandRows({ format: "exact-row-groups/1", identity: "shipId", constants: shipDefaults,
        groups: v.ships.map(({ shipId, ...values }) => ({ ids: [shipId], values })) }) });
    }
    if (v.format === "exact-row-groups/1") return visit(expandRows(v));
    if (Object.keys(v).length === 1 && typeof v.sameAs === "string" && v.sameAs.startsWith("sharedPrograms.")) {
      const key = v.sameAs.slice("sharedPrograms.".length);
      if (Object.hasOwn(sharedPrograms, key)) return visit(sharedPrograms[key]);
    }
    return Array.isArray(v) ? v.flatMap(child => child?.record === "module-table-group" ?
      visit(expandRows(child.data)) : [visit(child)]) :
      Object.fromEntries(Object.entries(v).map(([k, child]) => [k, visit(child)]));
  }
  return visit(body);
}
function project(name, value) {
  if (!value || typeof value !== "object") return value;
  if (name === "inspect_preview" && value.facet === "assumptions") return value;
  if (name === "inspect" && (value.facet === "full" || ["fleet", "squadron"].includes(value.kind))) return value;
  let result = cloneJSON(value);
  if (name === "ballistic_aim" || name === "coordinate_salvo") {
    (function round(v) {
      if (!v || typeof v !== "object") return;
      for (const [key, child] of Object.entries(v)) {
        if (v === result && ["flight", "proposal", "candidate", "command", "target", "arriveAt", "suggestedArriveAt", "window"].includes(key)) continue;
        if (typeof child === "number" && Number.isFinite(child)) v[key] = Number(child.toFixed(
          /heading|power|angle|bearing/i.test(key) ? 6 : 3));
        else round(child);
      }
    })(result);
  }
  if (name === "inspect" && equal(result.data?.next, result.next) && result.next) delete result.data.next;
  if ((name === "inspect" || name === "read_draft" && result.facet === "effective-orders") && Array.isArray(result.data)) {
    const records = result.data;
    if (records.length > 1 && records.every(row => row?.id && row.next?.id === row.id)) {
      const { id, ...pointer } = records[0].next;
      if (records.every(row => equal(Object.fromEntries(Object.entries(row.next).filter(([k]) => k !== "id")), pointer))) {
        result.rowNext = { ...pointer, idFrom: "row.id" };
        for (const row of records) delete row.next;
      }
    }
    const data = [];
    for (let i = 0; i < records.length;) {
      if (records[i]?.record !== "module-table") { data.push(records[i++]); continue; }
      let end = i + 1;
      while (records[end]?.record === "module-table") end++;
      const run = records.slice(i, end), grouped = groupedRows(run, "moduleId");
      data.push(...(Array.isArray(grouped) ? run : [{ record: "module-table-group", data: grouped }]));
      i = end;
    }
    result.data = data;
  }
  if (name === "inspect" && result.kind === "board" && result.data?.sites?.length) {
    for (const key of ["inspect", "threatPages"]) {
      const first = result.data.sites[0][key];
      if (!first) continue;
      const { id, ...template } = first;
      if (result.data.sites.every(site => site[key]?.id === site.bodyId &&
          equal(Object.fromEntries(Object.entries(site[key]).filter(([k]) => k !== "id")), template))) {
        (result.data.sitePages ||= { idFrom: "site.bodyId" })[key] = template;
        for (const site of result.data.sites) delete site[key];
      }
    }
    for (const site of result.data.sites) if (site.historicalEvidence &&
        ["aging", "stale", "unknown"].every(key => site.historicalEvidence[key] === 0) &&
        Object.keys(site.historicalEvidence).every(key => ["aging", "stale", "unknown", "inspect", "scope"].includes(key)))
      delete site.historicalEvidence;
    const combat = result.data.combat;
    if (combat?.window === null && combat.ownPulsesEmitted === 0) {
      for (const key of ["withheldEvents", "receivedEnemyLight", "receivedDirectedEnergyEvents", "shieldAbsorptionEvents",
        "shieldAbsorbedEnergy", "ownHpLost"]) if (combat[key] === null) delete combat[key];
      for (const key of ["hullColumns", "withheldReasonsCoverage", "receivedLightMeaning", "targetOutcome", "basis"])
        delete combat[key];
      if (combat.shields) for (const key of ["columns", "meaning", "recharge"]) delete combat.shields[key];
      if (combat.enemyEvidenceGroups) delete combat.enemyEvidenceGroups.meaning;
      combat.rules = { tool: "get_rules", arguments: { topic: "combat" } };
    }
    for (const [field, key] of [["coverage", "model"], ["historicalEvidence", "scope"]]) {
      const shared = result.data.sites[0][field]?.[key];
      if (shared && result.data.sites.every(site => equal(site[field]?.[key], shared))) {
        (result.data[field] ||= {})[key] = shared;
        for (const site of result.data.sites) delete site[field][key];
      }
    }
    (function empty(v) {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v.rows) && !v.rows.length) {
        delete v.rows; delete v.columns; delete v.meaning;
      }
      for (const [key, child] of Object.entries(v)) {
        if (child === null && /Epoch$|At$|AgeSeconds$|Result$/.test(key) ||
            Array.isArray(child) && !child.length || key === "omitted" &&
            child && Object.values(child).every(n => n === 0)) delete v[key];
        else empty(child);
      }
    })(result.data);
  }
  if (name === "inspect" && result.kind === "contact" && ["summary", "picture"].includes(result.facet)) {
    for (const row of Array.isArray(result.data) ? result.data : []) {
      if (row.rangeDiagnosis?.recoveries) row.rangeDiagnosis.recoveries = {
        codes: row.rangeDiagnosis.recoveryCodes || row.rangeDiagnosis.recoveries.map(r =>
          typeof r === "object" ? r.code || r.action : assumptionCode(r)),
        correctiveCall: { tool: "inspect", arguments: { kind: "contact", id: row.id || result.id, facet: "acquisition" } } };
      if (row.rangeDiagnosis) delete row.rangeDiagnosis.recoveryCodes;
      const readout = row.rangeDiagnosis?.ranging?.delivered;
      if (Number.isFinite(readout?.signalSNR)) readout.signalSNR = Number(readout.signalSNR.toPrecision(4));
      for (const key of ["age", "evidenceAge", "lastMeasurementAgeSeconds"]) if (Number.isFinite(row[key]))
        row[key] = Number(row[key].toFixed(2));
      if (row.kind === "bearing") {
        for (const key of ["x", "y", "vx", "vy", "positionSigma", "velocitySigma", "covariance"])
          if (row[key] === null) delete row[key];
        const epoch = row.measurementEpoch ?? row.epoch, age = row.evidenceAge ?? row.age;
        row.measurementEpoch = epoch; row.age = age;
        for (const key of ["epoch", "receivedAt", "stateEpoch"]) if (row[key] === epoch) delete row[key];
        delete row.evidenceAge;
        const observer = row.sourceId;
        if (observer && row.ownerId === observer && row.sensorSourceId === observer) {
          row.observerId = observer;
          delete row.sourceId; delete row.ownerId; delete row.sensorSourceId;
          if (row.origin?.observerId === observer && row.origin.trackId === row.id) delete row.origin;
          if (row.rangeDiagnosis?.receiverId === observer) delete row.rangeDiagnosis.receiverId;
        }
        (function compactEpochs(v) {
          if (!v || typeof v !== "object") return;
          for (const [key, child] of Object.entries(v)) {
            if (key === "provenance") continue;
            if (["epoch", "observedAt"].includes(key) && child === epoch ||
                /^(?:age|evidenceAge|ageSeconds|lastMeasurementAgeSeconds)$/.test(key) &&
                Number.isFinite(child) && Number(child.toFixed(2)) === age && v !== row) delete v[key];
            else compactEpochs(child);
          }
        })(row);
      }
    }
  }
  if (name === "validate_draft" && result.review) validationWarnings(result);
  if (name === "read_draft" && result.review) validationView(result);
  if (["draft_edit", "continue_orders", "validate_draft", "preview_draft", "set_captain_orders", "inspect_preview"].includes(name)) {
    (function clean(v, path = "") {
      if (!v || typeof v !== "object" || ["input", "patch"].includes(path)) return;
      if (v.preview && !["compatible", "fresh"].includes(v.preview.status)) delete v.preview.assumptions;
      if (Array.isArray(v.rows) && !v.rows.length) {
        delete v.rows; delete v.columns; delete v.meaning;
      }
      for (const [key, child] of Object.entries(v)) {
        clean(child, key);
      }
    })(result);
    if (Array.isArray(result.captainPolicy) && result.captainPolicy.every(row =>
        !row.preset && !row.rows?.length && !row.omitted)) {
      result.captainPolicy = { configured: 0 };
      delete result.captainLatency;
    }
    const changes = result.commitment?.changes;
    if (!changes || Array.isArray(changes)) {
      const changed = new Set((changes || []).flatMap(row => row.shipIds || []));
      for (const owner of [result, result.commitment].filter(Boolean)) if (Array.isArray(owner.ownership)) {
        const unchanged = owner.ownership.filter(row => !changed.has(row.shipId)).length;
        owner.ownership = owner.ownership.filter(row => changed.has(row.shipId));
        if (unchanged) owner.unchangedOwnership = unchanged;
        if (!owner.ownership.length) delete owner.ownership;
      }
    }
    if (result.coverage?.idle && name === "set_captain_orders")
      result.coverage.idle = result.coverage.idle.map(row => typeof row === "string" ? row : row.shipId);
    if (result.commitment?.next && name === "draft_edit") result.next = result.commitment.next;
    if (name === "preview_draft" && result.commitment) {
      const preview = result.commitment.preview;
      result.commitment = Object.fromEntries(
        ["status", "draftId", "revision", "hash", "validation", "blockers", "details"].filter(k => result.commitment[k] !== undefined)
          .map(k => [k, result.commitment[k]]));
      if (preview) result.commitment.preview = Object.fromEntries(["status", "horizonSeconds"]
        .filter(key => preview[key] !== undefined).map(key => [key, preview[key]]));
    }
  }
  if (name === "inspect" && result.kind === "map" && result.facet !== "full") {
    if (Array.isArray(result.data) && ["bodies", "gateways"].includes(result.facet)) result.data = table(result.data);
    else if (result.data) {
      if (result.data.bodies) result.data.bodies = table(result.data.bodies);
      if (result.data.gateways) {
        const layers = new Map();
        for (const row of result.data.gateways) {
          const layer = layers.get(row.layer) || [];
          layer.push(row); layers.set(row.layer, layer);
        }
        result.data.gateways = [...layers].map(([layer, rows]) => ({ layer,
          ...table(rows.map(({ layer, ...row }) => row)) }));
      }
    }
  }
  if (name === "inspect" && result.kind === "modules" && Array.isArray(result.data))
    result.data = groupedRows(result.data);
  if (name === "inspect" && result.kind === "contact" && result.facet !== "full" && Array.isArray(result.data))
    result.data = result.data.map(row => {
      const { provenance, ...measurement } = row;
      return { ...measurement, ...(provenance ? { originProvenance: provenance } : {}) };
    });
  (function group(v, key = "") {
    if (!v || typeof v !== "object") return;
    for (const [field, child] of Object.entries(v)) {
      if (Array.isArray(child) && child.length > 1 &&
          (field === "inventory" || field === "rows" && child.every(row => row?.moduleId && row?.type) ||
            ["ownership", "captainEffect"].includes(field) && child.every(row => row?.shipId)))
        v[field] = groupedRows(child, field === "rows" ? "moduleId" : ["ownership", "captainEffect"].includes(field) ? "shipId" : "id");
      else group(child, field);
    }
  })(result);
  if (["draft_edit", "continue_orders", "validate_draft", "set_captain_orders", "preview_draft", "read_draft"].includes(name) && result.commitment) {
    for (const key of ["snapshotId", "draftId", "revision", "hash"])
      if (Object.hasOwn(result, key) && equal(result[key], result.commitment[key])) delete result.commitment[key];
    if (equal(result.snapshotId, result.commitment.draftSnapshotId)) delete result.commitment.draftSnapshotId;
    for (const key of ["snapshotId", "revision", "hash", "valid"])
      if (Object.hasOwn(result, key) && equal(result[key], result.commitment.validation?.latest?.[key]))
        delete result.commitment.validation.latest[key];
  }
  if (["preview_draft", "inspect_preview"].includes(name) && result.decisionRoutes) {
    const routes = new Map(), route = (row, alternative) => {
      const key = JSON.stringify([alternative ?? row.alternative ?? null, row.shipId]);
      if (!routes.has(key)) routes.set(key, { ...(alternative ? { alternative } : {}), shipId: row.shipId });
      return routes.get(key);
    };
    function merge(target, source, scope) {
      for (const [key, child] of Object.entries(source)) {
        if (equal(target[key], child)) continue;
        if (!Object.hasOwn(target, key)) target[key] = child;
        else if (target[key] && child && typeof target[key] === "object" && typeof child === "object" &&
            !Array.isArray(target[key]) && !Array.isArray(child)) merge(target[key], child, scope);
        else if (typeof target[key] === "string" && target[key] === child?.status) target[key] = child;
        else (target[scope] ||= {})[key] = child;
      }
    }
    result.decisionRoutes.forEach(row => merge(route(row), row, "decision"));
    for (const summary of Array.isArray(result.coordination) ? result.coordination : []) if (summary.coordination?.rows) {
      for (const row of summary.coordination.rows) merge(route(row, summary.name), row, "coordination");
      delete summary.coordination.rows;
    }
    for (const key of ["routeSafety", "captureReadiness"]) if (result[key]?.rows) {
      for (const row of result[key].rows) {
        const { shipId, name: alternative, ...data } = row;
        const target = route(row, alternative);
        if (key === "captureReadiness") merge(target.eligibility ||= {}, data, "capture");
        else for (const [field, child] of Object.entries(data))
          merge(target, { [{ effectiveness: "completion" }[field] || field]: child }, "safety");
      }
      const { rows, ...coverage } = result[key];
      (result.routeCoverage ||= {})[key] = coverage;
      delete result[key];
    }
    result.routes = [...routes.values()];
    delete result.decisionRoutes;
  }
  if (["preview_draft", "inspect_preview"].includes(name) && result.previewId) {
    const codes = new Set();
    function encode(v, assumption = false) {
      if (typeof v === "string" && assumption) { const code = assumptionCode(v); codes.add(code); return code; }
      if (!v || typeof v !== "object") return v;
      return Array.isArray(v) ? v.map(child => encode(child, assumption)) :
        Object.fromEntries(Object.entries(v).map(([key, child]) => [key, encode(child, assumption || /^assumptions?$/.test(key))]));
    }
    result = encode(result);
    if (codes.size) result.assumptionAccess = { tool: "inspect_preview",
      arguments: { previewId: result.previewId, facet: "assumptions",
        ...(result.terminalReadiness && result.name ? { name: result.name } : {}) } };
    const shared = result.routes?.[0]?.assumptions;
    if (shared && result.routes.every(row => equal(row.assumptions, shared))) {
      result.routeAssumptions = shared;
      for (const row of result.routes) delete row.assumptions;
    }
  }
  return name === "inspect" && result.kind === "map" ? result : programs(result);
}
const names = new Set(["inspect", "read_draft", "draft_edit", "continue_orders", "set_captain_orders", "validate_draft", "preview_draft", "inspect_preview", "ballistic_aim", "coordinate_salvo"]);
function ballisticPlotSummary(result) {
  const keys = ["snapshotId", "solved", "status", "shipId", "arriveAt", "suggestedArriveAt", "arrivalMissKm", "blockedBodyId",
    "limitingConstraint", "limitingHull", "staged", "draftId", "revision", "hash", "validationRequired", "sealed", "next", "ordersIssued",
    "unstagedPattern", "terminalEvidence"];
  const failures = result.timing?.filter(row => !row.solved) ?? [];
  const evidence = result.timing?.filter(row => row.terminalEvidence) ?? [];
  return { ...Object.fromEntries(keys.filter(k => result[k] !== undefined).map(k => [k, result[k]])),
    ...(evidence.length ? { timing: evidence.slice(0, 3).map(({ shipId, terminalEvidence }) => ({ shipId, terminalEvidence })),
      ...(evidence.length > 3 && { omittedTerminalEvidence: evidence.length - 3 }) } : {}),
    ...(failures.length ? { deficits: failures.slice(0, 3).map(row => ({ shipId: row.shipId, arrivalMissKm: row.arrivalMissKm,
      blockedBodyId: row.blockedBodyId, limitingConstraint: row.limitingConstraint, code: row.issues?.[0]?.code })),
    ...(failures.length > 3 && { omittedDeficits: failures.length - 3 }) } : {}) };
}
function receiverHullRow(ship) {
  const row = { ...ship };
  if (Array.isArray(row.hardware) && row.hardware.length > 2) row.hardware = table(row.hardware);
  if (row.progress === null) delete row.progress;
  if (row.capture?.length === 0) delete row.capture;
  return row;
}
// The provider view omits duplicate handles; receipts and recovery summaries
// keep their ordinary shapes.
function wireResult(name, value) {
  if (!value || typeof value !== "object") return value;
  if (name === "orders" && value.draftId && value.commitment) {
    const commitment = { ...value.commitment };
    for (const k of ["snapshotId", "draftId", "revision", "hash"])
      if (value[k] !== undefined && value[k] === commitment[k]) delete commitment[k];
    if (value.snapshotId === commitment.draftSnapshotId) delete commitment.draftSnapshotId;
    return { ...value, commitment };
  }
  if (name === "situation" && value.scope === "receiver" && value.ships) {
    const result = { ...value, ships: value.ships.map(receiverHullRow) };
    for (const key of ["contacts", "survey"]) if (result[key]?.length === 0) delete result[key];
    return result;
  }
  return value;
}
module.exports = { project, table, groupedRows, expandRows, expand, names, assumptionCatalogue, situation, receiverHullRow, wireResult,
  ballisticPlotSummary };
