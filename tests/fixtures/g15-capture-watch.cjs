"use strict";
// Receiver-local Decision1 packet shaped like G15 capture hull a-1 at t=55.25:
// Sol's exact set_captain_orders program, an excavating hull at a contested
// site with merged allied tracks, per-contact fire control and (optionally)
// damage, beams, alerts and long histories. Values are deterministic.
const TAU = 2 * Math.PI;
const orders = "Secure Rime 1 by maintaining assigned capture flight. Do not reset a healthy task for contacts or contested work. On hull damage or shields below 45%, disable lasers and raise steady all-round shields without changing flight. Only reopen the inherited short, staggered laser-linked windows when reserve exceeds 80% and there has been no hull damage for at least 30 seconds; if uncertain stay protected. Resume capture only after failure or absent task with working hardware. No pursuit, outward extraction, departure or emergency power. Prepared damage response must protect immediately even if watch selection fails.";
const protect = { laser: { enabled: false }, shield: { enabled: true, width: TAU, strategy: "steady" } };
const program = () => ({ orders, reviewSeconds: 5, fallback: "continue",
  authority: { flightModes: ["capture"], systems: ["laser", "shield"] },
  responses: [{ id: "damage-turtle", when: "damage", minHpLoss: 1,
    description: "Immediately stop self-exposure on hull damage while preserving capture flight.", orders: { systems: structuredClone(protect) } }],
  watch: { options: [
    { id: "protect", label: "Close firing windows and defend excavation",
      chooseWhen: "Hull damage has been received recently, or current shield reserve is below 45%; prioritize this over firing.",
      change: { systems: structuredClone(protect) } },
    { id: "resume-fire", label: "Reopen short standing firing windows",
      chooseWhen: "Lasers were disabled for protection, shield reserve exceeds 80%, and no hull damage has been received for at least 30 seconds. Do not select if these conditions are uncertain.",
      change: { systems: { laser: { enabled: true }, shield: { enabled: true, width: TAU, strategy: "sync-open", syncSystem: "laser" } } } },
    { id: "resume-work", label: "Restore failed or interrupted capture",
      chooseWhen: "Assigned flight has failed or capture task is absent, live capture and propulsion remain, and the hull is not already actively capturing. Never reset a working task.",
      action: { verb: "resume-capture", site: "body:planet-4-moon-1" } }],
  wakeWhen: [{ id: "damage", condition: { type: "hp-loss", amount: 1 } },
    { id: "reserve", condition: { type: "shield-below", fraction: .45 } },
    { id: "flight", condition: { type: "flight-failed" } },
    { id: "capture-loss", condition: { type: "capability-lost", capability: "capture" } },
    { id: "drive-loss", condition: { type: "capability-lost", capability: "drive" } }] } });
function random(seed) {
  let s = seed >>> 0;
  return () => (s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 >>> 0) / 2 ** 32;
}
const hex = r => Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
const systems = () => ({
  navigation: { mode: "coast", heading: 5.814917440463494, power: 1, duration: 10, targetId: null },
  sensor: { mode: "auto", heading: 5.814917440463494, active: true, width: TAU, targetId: null, policy: "coverage" },
  laser: { mode: "auto", enabled: true, heading: 5.814917440463494, targetId: null, width: TAU, priority: "threat-utility",
    shieldPriority: "ignore", firePolicy: "standard", maxEvidenceAge: 30, schedule: { period: 2, duty: .15, phase: 0 } },
  shield: { enabled: true, mode: "fixed", heading: 5.814917440463494, targetId: null, width: TAU, strategy: "sync-open",
    syncSystem: "laser", syncGroupId: null, schedule: { period: 2, duty: 1, phase: 0 } },
  deceiver: { effect: "none", mode: "fixed", heading: 5.814917440463494, width: 2.5, targetId: null, signalTargetId: "self" },
  launch: { confidence: .75, priority: "grouped" } });
function g15CapturePacket({ program: installed = program(), seed = 15, time = 55.25, tracks = 88, bearings = 56,
  fireTargets = 64, damage = true, events = 0, friendly = 3, candidates = 1, messages = 0, operations = 0,
  retired = 20, cargo = 0, bodies = 12, alerts = damage } = {}) {
  const r = random(seed), ox = -2416542.68, oy = 1222268.09;
  const inventory = [...Array.from({ length: 10 }, (_, i) => ["drive", i]), ["sensor", 0],
    ...Array.from({ length: 5 }, (_, i) => ["laser", i]), ...Array.from({ length: 5 }, (_, i) => ["shield", i]), ["capture", 0]]
    .map(([type, i]) => ({ id: `a-1:${type}-${i + 1}`, type, hp: damage && type === "shield" && i < 2 ? 9.5 : 18, maxHp: 18, mass: 1,
      structureMass: 0, coldSignature: .013636363636363636, crossSection: .06545454545454545, alive: true }));
  const evidence = (origin, at) => ({ evidenceId: hex(r), originId: origin, observedAt: at, sentAt: at + .5, arrivedAt: at + .5 });
  const contacts = [];
  for (let i = 0; i < tracks; i++) {
    const at = time - Math.floor(r() * 90) / 2, sigma = .5 + r() * 40, observer = `a-${1 + i % 4}`;
    contacts.push({ id: `contact-a-1-${i + 1}`, kind: "track", layer: 0, x: ox + (r() - .5) * 2e4, y: oy + (r() - .5) * 2e4,
      vx: (r() - .5) * 80, vy: (r() - .5) * 80, epoch: at, receivedAt: at - 1, deliveredAt: at - .5, positionSigma: sigma,
      velocitySigma: sigma / 2, covariance: Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => r() * sigma)),
      confidence: .95, bearing: r() * TAU, observations: 100 + i,
      sourceId: observer, channel: "targeter", stateEpoch: at, measurementEpoch: at - .9, observationId: `observation-${observer}-${2000 + i}`,
      evidenceIds: Array.from({ length: 27 }, (_, k) => `observation-a-${1 + k % 4}-${1800 + 7 * k + i}`), evidenceIdsOmitted: 150,
      originReceiverId: observer, origin: { observerId: "a-1", trackId: `contact-a-1-${i + 1}` },
      lineage: [2, 3, 4].map(k => ({ observerId: `a-${k}`, trackId: `contact-a-${k}-${i + 1}` })), estimateReceiverId: observer,
      resolvedWith: Array.from({ length: i % 25 }, (_, k) => `contact-a-1-${tracks + bearings + k}`),
      measurement: { v: 1, observationId: `observation-${observer}-${2000 + i}`, epoch: at - .9, receivedAt: at - 1,
        deliveredAt: at - .6, acceptedAt: at - .5, exposureAt: at - 1, sentAt: at - .6, transmitAt: at - 1.03, sourceId: observer,
        originReceiverId: observer, sensorModuleIds: [`${observer}:sensor-1`], exposureId: `scan:3:${observer}:${i}`,
        scanId: `scan:3:${observer}:${i}:targeter` }, provenance: evidence(observer, at) });
  }
  for (let i = 0; i < bearings; i++) {
    const at = time - Math.floor(r() * 20) / 2, n = tracks + i + 1;
    contacts.push({ id: `contact-a-1-${n}`, kind: "bearing", layer: 0, x: null, y: null, vx: 0, vy: 0, epoch: at, receivedAt: at,
      deliveredAt: at + .5, positionSigma: null, velocitySigma: null, confidence: .3, bearing: r() * TAU,
      bearingSigma: .004, observations: 50 + i, sourceId: "a-1", channel: "scout", receiverX: ox, receiverY: oy,
      exposureId: `scan:3:a-1:${i}`, scanId: `scan:3:a-1:${i}:scout`, stateEpoch: at, measurementEpoch: at,
      observationId: `observation-a-1-${2400 + i}`, evidenceIds: [`observation-a-1-${2400 + i}`], evidenceIdsOmitted: 0,
      origin: { observerId: "a-1", trackId: `contact-a-1-${n}` }, lineage: [], estimateReceiverId: "a-1",
      measurement: { v: 1, observationId: `observation-a-1-${2400 + i}`, epoch: at, receivedAt: at, deliveredAt: at + .35,
        acceptedAt: at + .35, exposureAt: at, sourceId: "a-1", originReceiverId: "a-1", sensorModuleIds: ["a-1:sensor-1"],
        exposureId: `scan:3:a-1:${i}`, scanId: `scan:3:a-1:${i}:scout` }, provenance: evidence("a-1", at) });
  }
  const targets = Array.from({ length: fireTargets }, (_, i) => ({ contactId: i < contacts.length ? contacts[i].id : `track-a-1-${i}`,
    pulsesEmitted: damage && i < 3 ? 2 + i : 0, evaluated: 40 + i, eligible: damage && i < 3 ? 3 : 0,
    withheld: { "ranged-track-required": 30 + i % 7, "max-evidence-age": 10 + i % 5, ...(i % 3 ? {} : { "target-occluded": 2 }) },
    firePolicy: "standard", maxEvidenceAge: 30, evidenceAge: 50 + r() * 5, uncertaintyRadiusKm: 1000 + r() * 4e4, at: 54,
    evidenceEpoch: r() }));
  const incomingBeams = damage ? { receipts: 7, groups: [0, 1, 2].map(k => ({ bearing: 2.6 + k / 3, bearingSigma: .02,
    receipts: 3 - k, firstAt: time - 20 + k, lastAt: time - 2 + k / 2, age: 2 - k / 2, receivedEnergy: 410.5 * (3 - k) })),
  omittedGroups: 1, basis: "Received combat-light incidence bearings and energy at this receiver; not shooter identity or position." } : null;
  const directive = { flight: { mode: "capture", bodyId: "planet-4-moon-1" }, systems: systems(), moduleMissions: {} };
  const bodyList = [{ id: "star", name: "Sol", kind: "star", radius: 7e4, x: 0, y: 0, vx: 0, vy: 0 },
    ...Array.from({ length: Math.max(0, bodies - 1) }, (_, i) => {
      const planet = Math.floor(i / 3) + 1, moon = i % 3, a = r() * TAU, d = 4e5 * planet + moon * 3e3;
      return { id: moon ? `planet-${planet}-moon-${moon}` : `planet-${planet}`, name: `Body ${i}`, kind: moon ? "moon" : "planet",
        parentId: moon ? `planet-${planet}` : "star", radius: 1399.41 + i, mu: 24612.98, orbitRadius: d, phase: a, direction: 1,
        period: 144186.84, x: d * Math.cos(a), y: d * Math.sin(a), vx: 47.45 * Math.sin(a), vy: -47.45 * Math.cos(a) };
    })];
  if (!bodyList.some(b => b.id === "planet-4-moon-1"))
    bodyList.push({ id: "planet-4-moon-1", name: "Rime 1", kind: "moon", parentId: "planet-4", radius: 812, x: ox - 1200, y: oy + 300, vx: -14, vy: -27 });
  const alertList = alerts ? [
    { id: "damage", event: "damage", severity: 2, core: true, active: true, detectedAt: time - 3,
      detail: { episodeHpLoss: 17, lastDamageAt: time - 2, incomingBeams } },
    ...(alerts === true ? [] : Array.from({ length: alerts }, (_, i) => ({ id: `proximity:${contacts[i % contacts.length].id}`,
      event: "threat-proximity", severity: 1 + i % 2, core: false, active: true, detectedAt: time - i,
      detail: { contactId: contacts[i % contacts.length].id, epoch: time - 1, age: 1, closestApproach: 412.7 + i,
        secondsToClosest: 31.5, positionSigma: 18.2, basis: "Received constant-velocity estimate and uncertainty, not enemy truth." } })))] : [];
  return { version: 1, time,
    own: { id: "a-1", name: "Bastion", layer: 0, x: ox, y: oy, vx: -14.3365, vy: -27.8231, inventory, systems: systems(),
      flight: { mode: "capture", bodyId: "planet-4-moon-1", startedAt: 0 }, flightRevision: 1,
      shieldBank: damage ? 312.5 : 650, captureReceipts: [], captureTarget: { bodyId: "planet-4-moon-1", status: "committed",
        evidenceEpoch: 0, basis: "public-starting-site" },
      extraction: { bodyId: "planet-4-moon-1", active: true, excavation: 3005, requiredExcavation: 3600, coupling: 0,
        requiredCoupling: 300, complete: false, lastAt: time, blockedByOpposing: !!damage, status: damage ? "contested" : "working",
        reason: damage ? "opposing-extractor" : "excavating", action: "Maintain low orbit to finish excavation.", changedAt: .25 },
      fireControl: { targets }, cargoModules: Array.from({ length: cargo }, (_, i) => ({ moduleId: `a-1:capture-${i + 1}`, cargoId: `cargo-${i}` })),
      mass: 22, acceleration: .66, ...(incomingBeams ? { incomingBeams, damageResponse: { responseId: "damage-turtle", at: time - 2 } } : {}) },
    contacts,
    intelligence: { contacts: {}, bearings: Array.from({ length: 8 }, (_, i) => ({ layer: 0, observerId: "a-1", apertureId: "sensor-all",
      x: ox, y: oy, receivedAt: i / 4, anchored: true, spectrum: -.0123, spectrumSigma: .02, bearing: r() * TAU, sigma: .004,
      provenance: evidence("a-1", i / 4) })),
    operations: Array.from({ length: operations }, (_, i) => ({ id: `op-${i}`, kind: "relay", receivedAt: i, text: `Relay status ${i}: holding position near the site.` })),
    messages: Array.from({ length: messages }, (_, i) => ({ id: `m-${i}`, from: "a-4", receivedAt: i, text: `Contact report ${i}: two tracks bearing 2.6 rad.` })),
    friendly: Array.from({ length: friendly + 1 }, (_, i) => ({ id: `a-${i + 1}`, name: `Hull ${i + 1}`, layer: 0, x: ox + i * 300,
      y: oy - i * 200, vx: -14, vy: -27, epoch: time - i, provenance: evidence(`a-${i + 1}`, time - i) })),
    survey: { candidates: Array.from({ length: candidates }, (_, i) => ({ bodyId: i ? `planet-${i}` : "planet-4-moon-1", observations: 4 + i,
      confidence: i ? r() : 0, consistency: .1626, resolution: .7107, bestBearingResolution: .7107, evidenceSeconds: 0, evidenceSpan: 0,
      requiredEvidenceSeconds: 120, status: "ambiguous", updatedAt: .25 })), fix: null, nextId: 1, anchored: { bearings: [] },
    bodyEvidence: {}, mobile: { tracks: [] }, identification: {} },
    bearingHistoryLimitPerChannel: 4,
    retiredContacts: Object.fromEntries(contacts.slice(0, retired).map(c => [c.id, { ...c, retiredAt: time - 10 }])),
    contactAliases: Object.fromEntries(contacts.slice(0, retired).map((c, i) => [c.id, contacts[(i + 7) % contacts.length].id])) },
    fleetDirective: { ...directive, program: structuredClone(installed) },
    bodies: bodyList, public: { rules: { version: 17 } },
    knowledge: "Own hardware, original fleet directive, public ephemerides and ALL intelligence delivered to this receiver, including allied reports. No undelivered fleet intelligence or hidden world.",
    standingOrders: installed,
    events: [...(damage ? ["contacts", "damage"] : ["contacts"]), ...Array.from({ length: events }, (_, i) => i % 2 ? "damage" : "contacts")],
    hpLoss: damage ? 17 : 0, actions: installed.responses.map(a => ({ ...a })), alerts: alertList, urgent: !!damage, wakeConditions: [] };
}
module.exports = { g15CapturePacket, g15Program: program };
