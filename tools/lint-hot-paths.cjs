#!/usr/bin/env node
"use strict";
// Fail-closed Acorn AST structural & hot-path linter for cbeams.
// Deliberately provides NO comment-based disable directives or inline escape hatches.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

// Root `.js` modules that are explicitly browser UI or API/serialization boundaries.
// Every other root `.js` module (including any newly added simulation/physics/intel/
// targeting/captain/pattern module) is automatically enforced as a Tier-1 hot module.
const NON_HOT_JS_FILES = new Set([
  "adjutant-live.js",
  "adjutant-ui.js",
  "adjutant-voice.js",
  "combat-training.js",
  "game.js",
  "game-recording.js",
  "pattern-schema.js",
  "pattern-workshop.js",
  "play-commands-core.js",
  "play-commands.js",
  "play-state-combat.js",
  "play-state-core.js",
  "play-state-inspect.js",
  "play-state-routes.js",
  "play-state-situation.js",
  "play-state.js",
  "replays.js",
  "sensor-lab.js",
  "system-encounter.js",
  "system-site-courses.js",
  "system.js",
  "tactical-ui.js",
  "tutorial-scenario.js",
  "tutorial-ui.js",
]);

// Hot `.cjs` engine/replay/captain modules also forbid serialization, deep copying
// outside named ownership boundaries, and runtime inline require().
const HOT_CJS_FILES = new Set([
  "captain-doctrine.cjs",
  "captain-mutual-aid-core.cjs",
  "captain-mutual-aid.cjs",
  "mission-ledger.cjs",
  "officer-context.cjs",
  "officer-watch-policy.cjs",
  "replay-frames.cjs",
  "replay-sampling.cjs",
]);

const DEEP_CLONE_EXPORTS = new Set(["cloneJSON", "cloneJSONWork", "cloneJSONAsync"]);
const HOT_COPY_RATIONALE = "Deep cloning dominated numerical kernels in two failed engine rewrites. " +
  "Read owned or frozen records directly, reuse caller-owned scratch, or make a shallow projection at an actual escape boundary. " +
  "Do not replace it with another deep clone.";

// Each exception identifies the owner receiving the detached value. Do not allow
// a generic copy wrapper here: every call site must name its own boundary.
const HOT_DEEP_CLONE_ALLOWLIST = new Map([
  ["system-core.js", new Map([
    ["record", "stores independently retained event and turn-report details"],
    ["patchSystemOrder", "installs caller-provided fields into mutable system orders"],
    ["groupModuleMission", "hands reset orders private hull state for patching"],
    ["setEffectiveFlight", "installs an independent module capture commitment"],
    ["applySystemPatch", "installs a module-owned capture mission"],
    ["arrivalHulls", "gives each new hull independently editable deployment orders"],
    ["reconcileFlightCapture", "installs module-owned capture state that outlives the hull order"],
    ["normalizeFlight", "detaches a submitted route before resolving its layers in place"],
    ["observedOwnShip", "detaches the published hull's mutable state and shares one detached contact map"],
    ["observe", "detaches live evidence and state into a caller-owned observation"],
    ["detachLegacyPlanningWorld", "hands a cooperatively detached legacy world to the mutable forecast runner"],
  ])],
  ["module-topology.js", new Map([
    ["saveResources", "moves editable orders from hull ownership to physical module ownership"],
    ["standingSystems", "restores independently mutable order and owner records for the new topology"],
  ])],
  ["captain-safety.js", new Map([
    ["remainingFlight", "returns an editable rejoin route without exposing the saved flight"],
    ["returnPlan", "constructs an independent continuation order for validation and dispatch"],
    ["evasionPlan", "hands return orders and saved route progress to later decisions"],
  ])],
  ["captain-mutual-aid-core.cjs", new Map([
    ["edit", "starts a private copy-on-write response ledger on the first mutation"],
    ["review", "detaches independent retained decisions for the runtime and recorder"],
  ])],
  ["officer-context.cjs", new Map([
    ["retain", "pins exact paged tool output independent of later caller mutations"],
  ])],
  ["replay-frames.cjs", new Map([
    ["pick", "detaches the selected live fields placed in a retained render frame"],
    ["channel", "detaches delivered evidence for retention in a replay frame"],
    ["renderRelic", "detaches delivered fixes and cargo for retention in a replay frame"],
    ["privateSnapshot", "detaches live public sites and outcomes for the private replay frame"],
    ["event", "detaches the authoritative event for the deferred replay writer"],
  ])],
  ["replay-sampling.cjs", new Map([
    ["recordSnapshot", "retains independent cargo state for the next cadence comparison"],
    ["visibleEvent", "detaches a live event for a retained private render frame"],
    ["recentEvents", "detaches live events for a retained truth frame"],
  ])],
  ["system-preview-worker.js", new Map([
    ["onmessage", "normalizes values at the worker wire boundary to match HTTP JSON semantics"],
  ])],
]);

// Modules that own `receivedIntel.contacts` and `contactAliases` storage mutations
// (and maintain `evidenceRevision` invariants). All other modules must use `Fleet.*`.
const INTEL_OWNER_FILES = new Set([
  "fleet-intelligence.js",
  "fleet-contact-bubbles.js",
]);

// Complete fail-closed architectural layer DAG for EVERY root `.js`/`.cjs` file.
// Lower layers may NEVER depend on higher layers. Adding a new root `.js`/`.cjs`
// file without declaring its layer here fails lint (`unlayered-module`).
//   Layer 0: pure math, physics primitives, schemas, storage/transport utilities
//   Layer 1: combat simulation kernels (`combat-*.js`, `game-model.js`)
//   Layer 2: fleet intelligence, contact ownership & module topology
//   Layer 3: system core simulation & leaf subsystems (`system-core.js`, `pattern-*.js`)
//   Layer 4: captain orders/safety/reflexes & command validation (`play-commands.js`)
//   Layer 5: read-only play-state / observation views & strike plans
//   Layer 6: top-level simulation/captain/observation facades (`system-model.js`, `play-state.js`, `captain-model.js`)
//   Layer 7: server, persistence services, replay pipeline, officer adapters & commander controllers
//   Layer 8: experiment runners, skirmish harnesses, probes & offline audit tools
//   Layer 9: browser UI entrypoints
const MODULE_LAYERS = new Map([
  // Layer 0 — Primitives, pure physics, schemas & utility libraries
  ["agent-rules-pages.cjs", 0],
  ["agent-snapshots.cjs", 0],
  ["agent-surface-format.cjs", 0],
  ["boundary-state.cjs", 0],
  ["bounded-compile-job.cjs", 0],
  ["build-digest.cjs", 0],
  ["captain-schema.js", 0],
  ["captain-transport.cjs", 0],
  ["capture-geometry.js", 0],
  ["celestial-ephemeris.js", 0],
  ["combat-ux.cjs", 0],
  ["contact-targeting.js", 0],
  ["defense-plans.js", 0],
  ["dev-flags.cjs", 0],
  ["durable-store.cjs", 0],
  ["end-conditions.js", 0],
  ["fair-combat.js", 0],
  ["fair-plans.js", 0],
  ["fire-control-feedback.js", 0],
  ["fleet-catalogue.js", 0],
  ["tutorial-scenario.js", 0],
  ["fleet-contact-bubbles.js", 0],
  ["font-assets.cjs", 0],
  ["game-recording.js", 0],
  ["json-hash.cjs", 0],
  ["json-snapshot.js", 0],
  ["local-fleet.js", 0],
  ["match-records.cjs", 0],
  ["match-storage.cjs", 0],
  ["mission-ledger.cjs", 0],
  ["module-physics.js", 0],
  ["officer-context.cjs", 0],
  ["officer-probe-rubrics.cjs", 0],
  ["officer-providers.cjs", 0],
  ["officer-session.cjs", 0],
  ["officer-watch-policy.cjs", 0],
  ["officer-work-budget.cjs", 0],
  ["officer-work-store.cjs", 0],
  ["operator-failure.cjs", 0],
  ["orbital-kinematics.js", 0],
  ["ordinary-history.js", 0],
  ["ordinary-parameters.js", 0],
  ["ordinary-rules.js", 0],
  ["pattern-schema.js", 0],
  ["squadron-schema.js", 0],
  ["payload-audit.cjs", 0],
  ["performance-contracts.cjs", 0],
  ["planning-checkpoints.cjs", 0],
  ["planning-clock.cjs", 0],
  ["play-commands-core.js", 0],
  ["player-transport.cjs", 0],
  ["public-relic-rules.js", 0],
  ["receiver-diagnostics.js", 0],
  ["recorded-history.cjs", 0],
  ["relic-casualties.js", 0],
  ["replay-cache.cjs", 0],
  ["replay-combat.cjs", 0],
  ["replay-live-coverage.cjs", 0],
  ["replay-parallel.cjs", 0],
  ["replay-profile.cjs", 0],
  ["replay-sampling.cjs", 0],
  ["replays.js", 0],
  ["resource-monitor.cjs", 0],
  ["runtime-cache.cjs", 0],
  ["sensor-model.js", 0],
  ["signal-history.js", 0],
  ["signal-strategy.js", 0],
  ["skirmish-outcomes.cjs", 0],
  ["snapshot-codec.cjs", 0],
  ["spectral-law.js", 0],
  ["surface-avoidance.js", 0],
  ["system-ai-client.cjs", 0],
  ["system-formation.js", 0],
  ["system-policy.js", 0],
  ["system-primitives.js", 0],
  ["tactical-ui.js", 0],
  ["tool-recovery.cjs", 0],
  ["truth-ledger-extract.cjs", 0],
  ["truth-ledger-store.cjs", 0],
  ["truth-ledger-worker.cjs", 0],
  ["truth-ledger.cjs", 0],
  ["wake-rules.js", 0],
  // Layer 1 — Combat physics & helpers
  ["attack-plans.js", 1],
  ["combat-checkpoint.js", 1],
  ["combat-fire-control.js", 1],
  ["combat-helpers.js", 1],
  ["combat-model.js", 1],
  ["combat-passive.js", 1],
  ["combat-validation.js", 1],
  ["game-ai.cjs", 1],
  ["game-model.js", 1],
  // Layer 2 — Fleet intelligence, contact bubbles & module topology
  ["fleet-intelligence.js", 2],
  ["module-topology.js", 2],
  // Layer 3 — System core simulation & leaf subsystems
  ["officer-watch-budget.cjs", 3],
  ["pattern-bind.js", 3],
  ["pattern-flight.js", 3],
  ["pattern-instance.js", 3],
  ["pattern-links.js", 3],
  ["squadron-engine.js", 3],
  ["skirmish-scenario.js", 3],
  ["system-battle.js", 3],
  ["system-catalog.js", 3],
  ["system-core.js", 3],
  ["system-forecast.js", 3],
  ["system-intercept.js", 3],
  ["system-navigation.js", 3],
  ["system-sensing.js", 3],
  ["system-validation.js", 3],
  ["tutorial-drills.js", 3],
  // Layer 4 — Captain orders, safety, reflexes & command validation
  ["agent-reflection-schema.cjs", 4],
  ["captain-doctrine.cjs", 4],
  ["captain-mutual-aid-core.cjs", 4],
  ["captain-observation.js", 4],
  ["captain-orders.js", 4],
  ["captain-reactions.js", 4],
  ["captain-reflexes.js", 4],
  ["captain-safety.js", 4],
  ["captain-validation.js", 4],
  ["closed-tool-schema.cjs", 4],
  ["provider-schema.cjs", 4],
  ["game-defect.cjs", 4],
  ["order-tool-registry.cjs", 4],
  ["play-commands.js", 4],
  ["encounter-planner.js", 5],
  ["skirmish-captain-gate.cjs", 4],
  // Layer 5 — Read-only play-state / observation views & strike plans
  ["captain-comms.js", 5],
  ["pattern-strike.js", 5],
  ["play-state-combat.js", 5],
  ["play-state-core.js", 5],
  ["play-state-inspect.js", 5],
  ["play-state-routes.js", 5],
  ["play-state-situation.js", 5],
  ["system-observation.cjs", 5],
  // Layer 6 — Top-level simulation/captain/observation composition facades
  ["captain-model.js", 6],
  ["captain-mutual-aid.cjs", 6],
  ["play-state.js", 6],
  ["system-model.js", 6],
  ["system-captain-draft.js", 6],
  ["system-preview-client.js", 6],
  ["system-preview-shims.js", 6],
  ["system-preview-worker.js", 6],
  // Layer 7 — Server, persistence services, replay pipeline, officer adapters & player controllers
  ["adjutant-audio.cjs", 7],
  ["speech-wer.cjs", 7],
  ["adjutant-bridge.cjs", 7],
  ["adjutant-http.cjs", 7],
  ["adjutant-live.cjs", 7],
  ["adjutant-order-fields.cjs", 7],
  ["adjutant-service.cjs", 7],
  ["adjutant-views.cjs", 7],
  ["boundary-store.cjs", 7],
  ["captain-ack.cjs", 7],
  ["captain-planning.cjs", 7],
  ["captain-watch-review.cjs", 7],
  ["captain-strategies.cjs", 7],
  ["commander-map.cjs", 7],
  ["commander-tool-contract.cjs", 7],
  ["game-server.cjs", 7],
  ["officer-acp.cjs", 7],
  ["officer-decision-aid.cjs", 7],
  ["officer-policy.cjs", 7],
  ["officer-sdk.cjs", 7],
  ["pattern-compile.cjs", 7],
  ["pattern-inspect.js", 7],
  ["pattern-library.cjs", 7],
  ["pattern-workshop.cjs", 7],
  ["replay-facings.cjs", 7],
  ["replay-frames.cjs", 7],
  ["replay-live-hooks.cjs", 7],
  ["replay-live-worker.cjs", 7],
  ["replay-live.cjs", 7],
  ["replay-render.cjs", 7],
  ["replay-service.cjs", 7],
  ["replay-worker.cjs", 7],
  ["skirmish-officers.cjs", 7],
  ["system-acp-match.cjs", 7],
  ["system-acp-player.cjs", 7],
  ["system-acp-strike.cjs", 7],
  ["system-ai-opponent.cjs", 7],
  ["system-ai.cjs", 7],
  ["system-experiment-run.cjs", 7],
  ["system-player-run.cjs", 7],
  ["system-service.cjs", 7],
  // Layer 8 — Experiment runners, skirmish harnesses, probes & offline audits
  ["agent-surface-audit.cjs", 8],
  ["campaign.cjs", 8],
  ["officer-effort-probe.cjs", 8],
  ["officer-effort-report.cjs", 8],
  ["officer-probe-scenarios.cjs", 8],
  ["officer-refusal-probe.cjs", 8],
  ["replay-match.cjs", 8],
  ["replay-verify.cjs", 8],
  ["skirmish-audit.cjs", 8],
  ["skirmish-host-process.cjs", 8],
  ["skirmish-host.cjs", 8],
  ["skirmish-patterns.cjs", 8],
  ["skirmish-run.cjs", 8],
  ["skirmish-summary.cjs", 8],
  ["system-load-worker.cjs", 8],
  ["tactics-lab-scenario.cjs", 8],
  ["tactics-lab-starter.cjs", 8],
  ["tactics-lab-worker.cjs", 8],
  ["tactics-lab.cjs", 8],
  ["terra-ux-browser.cjs", 8],
  ["terra-ux-sdk-experiment.cjs", 8],
  ["terra-ux-sdk-player.cjs", 8],
  ["truth-ledger-benchmark.cjs", 8],
  // Layer 9 — Browser UI entrypoints
  ["adjutant-live.js", 9],
  ["adjutant-ui.js", 9],
  ["adjutant-voice.js", 9],
  ["combat-training.js", 9],
  ["game.js", 9],
  ["pattern-workshop.js", 9],
  ["sensor-lab.js", 9],
  ["system-encounter.js", 9],
  ["system-site-courses.js", 9],
  ["system.js", 9],
  ["tutorial-ui.js", 9],
  ["tutorial-director.cjs", 7],
]);

// Sub-module factories wired through a shared mutable `ctx` object in their parent composer.
// The linter statically verifies every `ctx.<prop>` read is provided by the parent and
// never read synchronously at factory-init time before `Object.assign(ctx, ...)` executes.
const CTX_FACTORY_PARENTS = new Map([
  ["play-state-core.js", ["play-state-combat.js", "play-state-inspect.js", "play-state-routes.js", "play-state-situation.js"]],
  ["system-core.js", ["system-sensing.js", "system-navigation.js", "system-validation.js", "system-forecast.js"]],
  ["captain-model.js", ["captain-validation.js", "captain-observation.js"]],
]);

const MAX_ENGINE_LINES = 4350;
const MANIFEST_ENTRYPOINTS = ["system-model.js", "combat-model.js", "play-state.js", "play-commands.js"];

const GLOBAL_NAMES = new Set(["globalThis", "global", "window", "self"]);
const BANNED_HOT_GLOBALS = new Set(["JSON", "structuredClone"]);
const INTEL_ACCESSOR_READERS = new Set(["contactsOf", "contactAliasesOf", "retiredContactsOf"]);
const INTEL_PICTURE_READERS = new Set(["ensure", "receiverPicture"]);
const HOT_WALL_CLOCK_ALLOWLIST = new Set([
  "captain-doctrine.cjs",
  "captain-model.js",
  "combat-checkpoint.js",
  "sensor-model.js",
]);
const ARRAY_MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"]);
const SKIP_DIRS = new Set([".git", "node_modules", "tests", ".test-work", "match-logs", "ux-runs"]);

// Strict ES + Node globals for `no-undef` on engine/service files (Layers 0..8).
const ENGINE_GLOBALS = new Set([
  "undefined", "NaN", "Infinity", "globalThis", "global", "window", "self", "console",
  "Object", "Array", "Function", "Boolean", "Symbol", "Error", "EvalError", "RangeError",
  "ReferenceError", "SyntaxError", "TypeError", "URIError", "AggregateError",
  "Number", "BigInt", "Math", "Date", "String", "RegExp", "Map", "Set", "WeakMap", "WeakSet",
  "Promise", "Proxy", "Reflect", "JSON", "Intl", "FinalizationRegistry", "WeakRef",
  "ArrayBuffer", "SharedArrayBuffer", "DataView", "Atomics",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array",
  "Int32Array", "Uint32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "parseInt", "parseFloat", "isNaN", "isFinite", "decodeURI", "decodeURIComponent",
  "encodeURI", "encodeURIComponent", "escape", "unescape",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask",
  "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController", "AbortSignal",
  "Event", "EventTarget", "CustomEvent", "Blob", "Buffer", "structuredClone", "atob", "btoa",
  "fetch", "Headers", "Request", "Response", "FormData", "ReadableStream", "WritableStream",
  "TransformStream", "crypto", "performance", "DOMException", "MessageChannel", "MessagePort",
  "process", "require", "module", "exports", "__filename", "__dirname", "arguments",
]);

function loadAcorn() {
  try { return require("acorn"); } catch {}
  // Worktrees share a parent repo's node_modules even before a local `npm ci`.
  try {
    const gitPath = path.join(ROOT, ".git");
    if (fs.statSync(gitPath).isFile()) {
      const text = fs.readFileSync(gitPath, "utf8");
      const m = text.match(/^gitdir:\s*(.+)$/m);
      if (m) {
        const common = path.resolve(path.resolve(ROOT, m[1].trim()), "..", "..", "..", "node_modules", "acorn");
        if (fs.existsSync(common)) return require(common);
      }
    }
  } catch {}
  throw new Error(
    "Hot-path structural linter requires `acorn` (fail-closed; no regex fallback). Run `npm ci` first."
  );
}

const acorn = loadAcorn();

function parseJS(source, relPath) {
  const clean = source.startsWith("#!") ? "//" + source.slice(2) : source;
  try {
    return acorn.parse(clean, {
      ecmaVersion: "latest",
      sourceType: "script",
      locations: true,
      allowHashBang: true,
      allowReturnOutsideFunction: true,
    });
  } catch {
    try {
      return acorn.parse(clean, {
        ecmaVersion: "latest",
        sourceType: "module",
        locations: true,
        allowHashBang: true,
      });
    } catch (err) {
      throw new Error(`Failed to parse ${relPath}: ${err.message}`);
    }
  }
}

function staticString(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1)
    return node.quasis[0].value.cooked;
  return null;
}

function staticPropertyKey(prop) {
  if (!prop || (prop.type !== "Property" && prop.type !== "MethodDefinition")) return null;
  if (!prop.computed) {
    if (prop.key.type === "Identifier") return prop.key.name;
    if (prop.key.type === "Literal") return String(prop.key.value);
    return null;
  }
  const s = staticString(prop.key);
  if (s !== null) return s;
  if (prop.key.type === "Literal" && typeof prop.key.value === "number") return String(prop.key.value);
  return null;
}

function unwrapChain(node) {
  return node && node.type === "ChainExpression" ? node.expression : node;
}

function propName(member) {
  if (!member || member.type !== "MemberExpression") return null;
  if (!member.computed) return member.property.type === "Identifier" ? member.property.name : null;
  return staticString(member.property);
}

function isGlobalObject(node) {
  node = unwrapChain(node);
  return !!node && node.type === "Identifier" && GLOBAL_NAMES.has(node.name);
}

function isJSONObject(node) {
  node = unwrapChain(node);
  if (!node) return false;
  if (node.type === "Identifier" && node.name === "JSON") return true;
  if (node.type === "MemberExpression" && isGlobalObject(node.object) && propName(node) === "JSON") return true;
  return false;
}

function isJSONMethodCall(node, method) {
  node = unwrapChain(node);
  if (!node || node.type !== "CallExpression") return false;
  const callee = unwrapChain(node.callee);
  return callee.type === "MemberExpression" && isJSONObject(callee.object) && propName(callee) === method;
}

function containsJSONStringify(node, aliasLookup) {
  node = unwrapChain(node);
  if (!node || typeof node !== "object") return false;
  if (isJSONMethodCall(node, "stringify")) return true;
  if (node.type === "Identifier" && aliasLookup && aliasLookup.isStringifyVar(node.name)) return true;
  if (node.type === "CallExpression") {
    const callee = unwrapChain(node.callee);
    if (callee && callee.type === "Identifier" && aliasLookup && aliasLookup.isStringifyFn(callee.name)) return true;
    if (callee && callee.type === "MemberExpression" && containsJSONStringify(callee.object, aliasLookup)) return true;
  }
  if (node.type === "LogicalExpression") return containsJSONStringify(node.left, aliasLookup) || containsJSONStringify(node.right, aliasLookup);
  if (node.type === "ConditionalExpression") return containsJSONStringify(node.consequent, aliasLookup) || containsJSONStringify(node.alternate, aliasLookup);
  if (node.type === "SequenceExpression") return node.expressions.some(e => containsJSONStringify(e, aliasLookup));
  return false;
}

function isFleetReceiver(node) {
  node = unwrapChain(node);
  if (!node) return false;
  if (node.type === "Identifier") return /fleet/i.test(node.name) || node.name === "F";
  if (node.type === "MemberExpression") {
    const p = propName(node);
    return p != null && (/fleet/i.test(p) || p === "F");
  }
  return false;
}

function isFleetIntelReaderCall(node) {
  node = unwrapChain(node);
  if (!node || node.type !== "CallExpression") return null;
  const callee = unwrapChain(node.callee);
  if (!callee || callee.type !== "MemberExpression") return null;
  const m = propName(callee);
  if (!INTEL_ACCESSOR_READERS.has(m)) return null;
  if (isFleetReceiver(callee.object))
    return `Fleet.${m}(...)`;
  return null;
}

function isFleetPictureReaderCall(node) {
  node = unwrapChain(node);
  if (!node || node.type !== "CallExpression") return null;
  const callee = unwrapChain(node.callee);
  if (!callee || callee.type !== "MemberExpression") return null;
  const m = propName(callee);
  if (!INTEL_PICTURE_READERS.has(m)) return null;
  if (isFleetReceiver(callee.object))
    return `Fleet.${m}(...)`;
  return null;
}

function isIntelContainer(node, aliasLookup) {
  node = unwrapChain(node);
  if (!node) return null;
  if (node.type === "Identifier" && aliasLookup) {
    const mapped = aliasLookup.intelContainerOf(node.name);
    if (mapped) return mapped;
    if (aliasLookup.isIntelAlias(node.name)) return "receivedIntel";
  }
  const reader = isFleetIntelReaderCall(node);
  if (reader) return reader;
  const picReader = isFleetPictureReaderCall(node);
  if (picReader) return "receivedIntel";
  if (node.type !== "MemberExpression") return null;
  const name = propName(node);
  if (name === "contactAliases" || name === "retiredContacts") return name;
  if (name === "receivedIntel") return "receivedIntel";
  if (name === "contacts") {
    const parent = unwrapChain(node.object);
    if (parent && parent.type === "MemberExpression" && propName(parent) === "receivedIntel")
      return "receivedIntel.contacts";
    const parentPic = isFleetPictureReaderCall(parent);
    if (parentPic) return `${parentPic}.contacts`;
    if (parent && parent.type === "Identifier" && aliasLookup && aliasLookup.isIntelAlias(parent.name))
      return "receivedIntel.contacts";
  }
  return null;
}

function intelMutationTarget(node, aliasLookup) {
  node = unwrapChain(node);
  if (!node || node.type !== "MemberExpression") return null;
  const direct = isIntelContainer(node, aliasLookup);
  if (direct) return direct;
  const container = isIntelContainer(node.object, aliasLookup);
  if (container && container !== "receivedIntel") return `${container}[...]`;
  if (container === "receivedIntel") {
    const p = propName(node);
    if (p === "contacts" || p === "contactAliases" || p === "retiredContacts") return `receivedIntel.${p}`;
  }
  return null;
}

// Detect UMD wrapper IIFE anywhere in top-level statements (does not rely on ast.body.length === 1).
function umdAllowedFunctions(ast) {
  const allowed = new Set();
  for (const stmt of ast.body) {
    if (stmt.type !== "ExpressionStatement") continue;
    const expr = stmt.expression;
    if (expr.type !== "CallExpression") continue;
    const callee = expr.callee;
    if (callee.type !== "FunctionExpression" && callee.type !== "ArrowFunctionExpression") continue;
    const isUmd = callee.params.length >= 2 &&
      callee.params[0].type === "Identifier" && callee.params[1].type === "Identifier" &&
      expr.arguments.some(a => a.type === "FunctionExpression" || a.type === "ArrowFunctionExpression");
    if (isUmd) {
      allowed.add(callee);
      for (const arg of expr.arguments) {
        if (arg.type === "FunctionExpression" || arg.type === "ArrowFunctionExpression") allowed.add(arg);
      }
    }
  }
  return allowed;
}

function walkAST(node, parent, key, fnDepth, umdFns, visit) {
  if (!node || typeof node !== "object") return;
  let nextDepth = fnDepth;
  if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
    if (!umdFns.has(node)) nextDepth = fnDepth + 1;
  }
  visit(node, parent, key, nextDepth);
  for (const k of Object.keys(node)) {
    if (k === "start" || k === "end" || k === "loc" || k === "range" || k === "type") continue;
    const child = node[k];
    if (Array.isArray(child)) {
      for (const item of child) if (item && typeof item.type === "string") walkAST(item, node, k, nextDepth, umdFns, visit);
    } else if (child && typeof child.type === "string") {
      walkAST(child, node, k, nextDepth, umdFns, visit);
    }
  }
}

function isValueReferenceIdentifier(node, parent, key) {
  if (!parent) return true;
  if (parent.type === "MemberExpression" && key === "property" && !parent.computed) return false;
  if (parent.type === "Property" && key === "key" && !parent.computed && !parent.shorthand) return false;
  if (parent.type === "MethodDefinition" && key === "key" && !parent.computed) return false;
  if (parent.type === "PropertyDefinition" && key === "key" && !parent.computed) return false;
  if ((parent.type === "LabeledStatement" || parent.type === "BreakStatement" || parent.type === "ContinueStatement") && key === "label")
    return false;
  return true;
}

function isHotModule(relPath) {
  const norm = relPath.split(path.sep).join("/");
  if (norm.includes("/")) return false;
  if (HOT_CJS_FILES.has(norm)) return true;
  return norm.endsWith(".js") && !NON_HOT_JS_FILES.has(norm);
}

function isIntelOwner(relPath) {
  return INTEL_OWNER_FILES.has(relPath.split(path.sep).join("/"));
}

// Fail-closed: EVERY module in engine layers 0..4 and 6 (except INTEL_OWNER_FILES)
// must never directly access `.receivedIntel` or `.contactAliases`.
function isLiveSimEngine(relPath) {
  const norm = relPath.split(path.sep).join("/");
  if (INTEL_OWNER_FILES.has(norm)) return false;
  const layer = MODULE_LAYERS.get(norm);
  return layer !== undefined && ((layer >= 0 && layer <= 4) || layer === 6);
}

function isSizeCappedEngine(relPath) {
  const norm = relPath.split(path.sep).join("/");
  const layer = MODULE_LAYERS.get(norm);
  if (layer !== undefined) return layer <= 8;
  return isHotModule(norm);
}

function isNoUndefTarget(relPath) {
  const norm = relPath.split(path.sep).join("/");
  const layer = MODULE_LAYERS.get(norm);
  // All engine & service modules (Layers 0..8); excludes browser-DOM UI Layer 9 and scripts outside root.
  if (layer !== undefined) return layer <= 8 && norm !== "replays.js" && norm !== "tactical-ui.js" && norm !== "game-recording.js";
  return false;
}

// Full Node relative import extractor (`./` and `../`, extensionless, `/index.js`, etc.).
function rawRelativeRequire(node) {
  if (node.type !== "CallExpression") return null;
  const callee = unwrapChain(node.callee);
  if (!callee || callee.type !== "Identifier" || callee.name !== "require") return null;
  if (node.arguments.length !== 1) return null;
  const arg = staticString(node.arguments[0]);
  if (!arg || (!arg.startsWith("./") && !arg.startsWith("../"))) return null;
  return arg;
}

function resolveRelativeTarget(root, relFile, spec) {
  const dir = path.posix.dirname(relFile);
  const base = path.posix.normalize(dir === "." ? spec : `${dir}/${spec}`);
  // Match Node's CJS resolver: extensionless specifiers probe `.js`, `.json`, `/index.js` — never `.cjs`.
  const candidates = [
    base,
    `${base}.js`,
    `${base}.json`,
    `${base}/index.js`,
  ];
  for (const cand of candidates) {
    if (cand.startsWith("..")) continue;
    const full = path.join(root, cand);
    try {
      if (fs.statSync(full).isFile()) return cand;
    } catch {}
  }
  return null;
}

function checkNoUndef(ast, relPath) {
  const findings = [];
  const scopes = [new Set(ENGINE_GLOBALS)];

  function declarePattern(pat, scope) {
    if (!pat) return;
    switch (pat.type) {
      case "Identifier": scope.add(pat.name); break;
      case "RestElement": declarePattern(pat.argument, scope); break;
      case "AssignmentPattern": declarePattern(pat.left, scope); break;
      case "ArrayPattern": pat.elements.forEach(e => declarePattern(e, scope)); break;
      case "ObjectPattern":
        pat.properties.forEach(p => declarePattern(p.type === "RestElement" ? p.argument : p.value, scope));
        break;
    }
  }
  function hoist(stmts, fnScope, blockScope) {
    for (const s of stmts || []) {
      if (!s) continue;
      if (s.type === "FunctionDeclaration" && s.id) blockScope.add(s.id.name);
      else if (s.type === "ClassDeclaration" && s.id) blockScope.add(s.id.name);
      else if (s.type === "VariableDeclaration") {
        const target = s.kind === "var" ? fnScope : blockScope;
        for (const d of s.declarations) declarePattern(d.id, target);
      } else if (s.type === "ImportDeclaration") {
        for (const sp of s.specifiers) if (sp.local) blockScope.add(sp.local.name);
      } else if ((s.type === "ExportNamedDeclaration" || s.type === "ExportDefaultDeclaration") && s.declaration) {
        hoist([s.declaration], fnScope, blockScope);
      }
    }
  }
  function hoistVarsDeep(node, fnScope) {
    if (!node || typeof node !== "object") return;
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return;
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      for (const d of node.declarations) declarePattern(d.id, fnScope);
    }
    for (const k of Object.keys(node)) {
      if (k === "loc" || k === "start" || k === "end") continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(c => hoistVarsDeep(c, fnScope));
      else if (v && typeof v === "object" && v.type) hoistVarsDeep(v, fnScope);
    }
  }
  function isDeclared(name) {
    for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return true;
    return false;
  }
  function visitPatternDefaults(pat, fnScope) {
    if (!pat) return;
    if (pat.type === "AssignmentPattern") { visitPatternDefaults(pat.left, fnScope); visit(pat.right, fnScope); }
    else if (pat.type === "ArrayPattern") pat.elements.forEach(e => visitPatternDefaults(e, fnScope));
    else if (pat.type === "ObjectPattern") pat.properties.forEach(p => {
      if (p.type === "RestElement") visitPatternDefaults(p.argument, fnScope);
      else { if (p.computed) visit(p.key, fnScope); visitPatternDefaults(p.value, fnScope); }
    });
    else if (pat.type === "RestElement") visitPatternDefaults(pat.argument, fnScope);
  }
  function visit(node, fnScope) {
    if (!node || typeof node !== "object") return;
    switch (node.type) {
      case "Program": {
        const s = new Set(); scopes.push(s);
        hoist(node.body, s, s); hoistVarsDeep(node, s);
        for (const st of node.body) visit(st, s);
        scopes.pop(); return;
      }
      case "BlockStatement": {
        const s = new Set(); scopes.push(s);
        hoist(node.body, fnScope, s);
        for (const st of node.body) visit(st, fnScope);
        scopes.pop(); return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const s = new Set(); scopes.push(s);
        if (node.id && node.type === "FunctionExpression") s.add(node.id.name);
        for (const p of node.params) { declarePattern(p, s); visitPatternDefaults(p, s); }
        if (node.body.type === "BlockStatement") {
          hoist(node.body.body, s, s);
          hoistVarsDeep(node.body, s);
          for (const st of node.body.body) visit(st, s);
        } else visit(node.body, s);
        scopes.pop(); return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const s = new Set(); scopes.push(s);
        if (node.id && node.type === "ClassExpression") s.add(node.id.name);
        visit(node.superClass, fnScope);
        visit(node.body, fnScope);
        scopes.pop(); return;
      }
      case "ForStatement": {
        const s = new Set(); scopes.push(s);
        if (node.init && node.init.type === "VariableDeclaration") hoist([node.init], fnScope, s);
        visit(node.init, fnScope); visit(node.test, fnScope); visit(node.update, fnScope); visit(node.body, fnScope);
        scopes.pop(); return;
      }
      case "ForInStatement":
      case "ForOfStatement": {
        const s = new Set(); scopes.push(s);
        if (node.left && node.left.type === "VariableDeclaration") hoist([node.left], fnScope, s);
        else visit(node.left, fnScope);
        visit(node.right, fnScope); visit(node.body, fnScope);
        scopes.pop(); return;
      }
      case "CatchClause": {
        const s = new Set(); scopes.push(s);
        if (node.param) declarePattern(node.param, s);
        visit(node.body, fnScope);
        scopes.pop(); return;
      }
      case "SwitchStatement": {
        visit(node.discriminant, fnScope);
        const s = new Set(); scopes.push(s);
        for (const c of node.cases) hoist(c.consequent, fnScope, s);
        for (const c of node.cases) { visit(c.test, fnScope); for (const st of c.consequent) visit(st, fnScope); }
        scopes.pop(); return;
      }
      case "VariableDeclarator":
        visitPatternDefaults(node.id, fnScope);
        visit(node.init, fnScope);
        return;
      case "MemberExpression":
        visit(node.object, fnScope);
        if (node.computed) visit(node.property, fnScope);
        return;
      case "Property":
        if (node.computed) visit(node.key, fnScope);
        visit(node.value, fnScope);
        return;
      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.computed) visit(node.key, fnScope);
        visit(node.value, fnScope);
        return;
      case "LabeledStatement": visit(node.body, fnScope); return;
      case "BreakStatement":
      case "ContinueStatement":
      case "ImportDeclaration": return;
      case "UnaryExpression":
        if (node.operator === "typeof" && node.argument.type === "Identifier") return;
        visit(node.argument, fnScope); return;
      case "Identifier":
        if (!isDeclared(node.name)) {
          const loc = node.loc && node.loc.start ? node.loc.start : { line: 1, column: 0 };
          findings.push({
            file: relPath, line: loc.line, column: loc.column + 1, rule: "no-undef",
            message: `Undeclared identifier \`${node.name}\` can crash this path at runtime. Declare, import, or pass it explicitly.`,
          });
        }
        return;
    }
    for (const k of Object.keys(node)) {
      if (k === "loc" || k === "start" || k === "end") continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(c => visit(c, fnScope));
      else if (v && typeof v === "object" && v.type) visit(v, fnScope);
    }
  }
  visit(ast, scopes[0]);
  return findings;
}

// Lexically-scoped local alias tracker for:
//  - `const s = JSON.stringify(...)` / `function ser(x) { return JSON.stringify(x); }`
//  - `const intel = ship.receivedIntel`
//  - `const c = Fleet.contactsOf(ship)` / `ship.receivedIntel.contacts` / `.contactAliases` / `.retiredContacts`
//  - JSON snapshot imports, namespace members and their local aliases
// Each function/block pushes a new lexical frame; re-declaring the same name in an inner scope
// cleanly shadows (and clears) any outer alias, preventing cross-function false positives.
function createAliasTracker(relPath) {
  const frames = [new Map()];
  function bind(name, entry) { frames[frames.length - 1].set(name, entry); }
  function clearPattern(pat) {
    if (!pat) return;
    if (pat.type === "Identifier") bind(pat.name, null);
    else if (pat.type === "RestElement") clearPattern(pat.argument);
    else if (pat.type === "AssignmentPattern") clearPattern(pat.left);
    else if (pat.type === "ArrayPattern") pat.elements.forEach(clearPattern);
    else if (pat.type === "ObjectPattern") pat.properties.forEach(p => clearPattern(p.type === "RestElement" ? p.argument : p.value));
  }
  function classifyInit(init) {
    init = unwrapChain(init);
    if (!init) return null;
    if (init.type === "Identifier") {
      const alias = lookup(init.name);
      if (alias?.kind === "snapshotModule" || alias?.kind === "deepClone") return alias;
    }
    if (init.type === "CallExpression") {
      const spec = rawRelativeRequire(init) ??
        (relPath === "system-preview-worker.js" && init.callee.name === "load" ? staticString(init.arguments[0]) : null);
      if (spec && /^json-snapshot(?:\.js)?$/.test(path.posix.normalize(spec))) return { kind: "snapshotModule" };
    }
    if (isJSONMethodCall(init, "stringify")) return { kind: "stringifyVar" };
    if ((init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") &&
        init.body && isJSONMethodCall(init.body, "stringify")) return { kind: "stringifyFn" };
    if (init.type === "MemberExpression" && propName(init) === "receivedIntel") return { kind: "intelAlias" };
    if (isFleetPictureReaderCall(init)) return { kind: "intelAlias" };
    const reader = isFleetIntelReaderCall(init);
    if (reader) return { kind: "intelContainer", label: reader };
    if (init.type === "MemberExpression") {
      const pn = propName(init);
      if (DEEP_CLONE_EXPORTS.has(pn) && classifyInit(init.object)?.kind === "snapshotModule")
        return { kind: "deepClone", label: pn };
      if (pn === "contactAliases" || pn === "retiredContacts") return { kind: "intelContainer", label: pn };
      if (pn === "contacts" && init.object.type === "MemberExpression" && propName(init.object) === "receivedIntel") {
        return { kind: "intelContainer", label: "receivedIntel.contacts" };
      }
      const parentPic = isFleetPictureReaderCall(init.object);
      if (pn === "contacts" && parentPic) {
        return { kind: "intelContainer", label: `${parentPic}.contacts` };
      }
      if (pn === "contacts" && init.object.type === "Identifier" && lookup(init.object.name)?.kind === "intelAlias") {
        return { kind: "intelContainer", label: "receivedIntel.contacts" };
      }
    }
    return null;
  }
  function lookup(name) {
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i].has(name)) return frames[i].get(name);
    }
    return null;
  }
  function bindSnapshot(pat, init, set = bind) {
    if (pat.type !== "Identifier" && pat.type !== "ObjectPattern") return;
    const alias = classifyInit(init);
    if (pat.type === "Identifier" && (alias?.kind === "deepClone" || alias?.kind === "snapshotModule")) {
      set(pat.name, alias);
    } else if (pat.type === "ObjectPattern" && alias?.kind === "snapshotModule") {
      for (const prop of pat.properties) {
        const label = staticPropertyKey(prop);
        const target = prop.value?.type === "AssignmentPattern" ? prop.value.left : prop.value;
        if (DEEP_CLONE_EXPORTS.has(label) && target?.type === "Identifier")
          set(target.name, { kind: "deepClone", label });
      }
    }
  }
  function bindImport(node) {
    if (!/^\.\/json-snapshot(?:\.js)?$/.test(node.source.value)) return;
    for (const { type, local, imported } of node.specifiers) {
      const label = imported?.name ?? imported?.value;
      if (type === "ImportNamespaceSpecifier" || type === "ImportDefaultSpecifier")
        bind(local.name, { kind: "snapshotModule" });
      else if (DEEP_CLONE_EXPORTS.has(label)) bind(local.name, { kind: "deepClone", label });
    }
  }
  function enter(node) {
    const isScope = node.type === "BlockStatement" || node.type === "Program" ||
      node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" ||
      node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement" || node.type === "CatchClause";
    if (isScope) {
      frames.push(new Map());
      if (node.params) for (const p of node.params) clearPattern(p);
      if (node.param) clearPattern(node.param);
      const stmts = node.body && Array.isArray(node.body) ? node.body : null;
      if (stmts) {
        for (const s of stmts) {
          if (s && s.type === "FunctionDeclaration" && s.id) {
            const isSer = s.body && s.body.body.length === 1 && s.body.body[0].type === "ReturnStatement" &&
              isJSONMethodCall(s.body.body[0].argument, "stringify");
            bind(s.id.name, isSer ? { kind: "stringifyFn" } : null);
          }
          if (s.type === "VariableDeclaration") for (const d of s.declarations) clearPattern(d.id);
          if (s.type === "ImportDeclaration") bindImport(s);
        }
        // A function body declared before its import can still run after initialization.
        for (const s of stmts) {
          const decl = s.type === "ExportNamedDeclaration" ? s.declaration : s;
          if (decl?.type === "VariableDeclaration") for (const d of decl.declarations) bindSnapshot(d.id, d.init);
        }
      }
    }
    if (node.type === "VariableDeclarator") {
      if (node.id.type === "Identifier") {
        bind(node.id.name, classifyInit(node.init));
      } else {
        clearPattern(node.id);
        bindSnapshot(node.id, node.init);
      }
    }
    if (node.type === "AssignmentExpression")
      bindSnapshot(node.left, node.right, (name, alias) => {
        for (let i = frames.length - 1; i >= 0; i--)
          if (frames[i].has(name)) { frames[i].set(name, alias); break; }
      });
    return isScope;
  }
  function leave(pushed) { if (pushed) frames.pop(); }
  return {
    enter, leave,
    deepCloneOf: callee => {
      callee = unwrapChain(callee);
      const alias = classifyInit(callee) ?? (["call", "apply", "bind"].includes(propName(callee)) ?
        classifyInit(callee.object) : null);
      return alias?.kind === "deepClone" ? alias.label : null;
    },
    isStringifyVar: name => lookup(name)?.kind === "stringifyVar",
    isStringifyFn: name => lookup(name)?.kind === "stringifyFn",
    isIntelAlias: name => lookup(name)?.kind === "intelAlias",
    intelContainerOf: name => { const e = lookup(name); return e?.kind === "intelContainer" ? e.label : null; },
  };
}

function walkASTScoped(node, parent, key, fnDepth, inAsyncFn, umdFns, tracker, visit, enclosing = null) {
  if (!node || typeof node !== "object") return;
  const pushed = tracker.enter(node);
  let nextDepth = fnDepth;
  let nextAsync = inAsyncFn;
  if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
    if (!umdFns.has(node)) {
      nextDepth = fnDepth + 1;
      nextAsync = Boolean(node.async);
      enclosing = node.id?.name ?? (
        parent?.type === "VariableDeclarator" ? parent.id.name :
        parent?.type === "MethodDefinition" || parent?.type === "Property" ? staticPropertyKey(parent) :
        parent?.type === "AssignmentExpression" ? propName(parent.left) : null) ?? enclosing;
    }
  }
  visit(node, parent, key, nextDepth, nextAsync, enclosing);
  for (const k of Object.keys(node)) {
    if (k === "start" || k === "end" || k === "loc" || k === "range" || k === "type") continue;
    const child = node[k];
    if (Array.isArray(child)) {
      for (const item of child) if (item && typeof item.type === "string") walkASTScoped(item, node, k, nextDepth, nextAsync, umdFns, tracker, visit, enclosing);
    } else if (child && typeof child.type === "string") {
      walkASTScoped(child, node, k, nextDepth, nextAsync, umdFns, tracker, visit, enclosing);
    }
  }
  tracker.leave(pushed);
}

function lintSource(source, relPath, preParsedAst = null) {
  // Deliberately NO comment-based disable directives or inline escape hatches.
  const norm = relPath.split(path.sep).join("/");
  const findings = [];
  const hot = isHotModule(norm);
  const owner = isIntelOwner(norm);
  const liveSim = isLiveSimEngine(norm);
  const ast = preParsedAst || parseJS(source, norm);
  const umdFns = umdAllowedFunctions(ast);
  const aliases = createAliasTracker(norm);

  const push = (node, rule, message) => {
    const loc = node && node.loc && node.loc.start ? node.loc.start : { line: 1, column: 0 };
    findings.push({ file: norm, line: loc.line, column: loc.column + 1, rule, message });
  };

  // Engine file size ceiling (prevents re-accumulating god files).
  if (isSizeCappedEngine(norm)) {
    const lineCount = source.split("\n").length;
    if (lineCount > MAX_ENGINE_LINES) {
      findings.push({
        file: norm, line: 1, column: 1, rule: "engine-file-size-ceiling",
        message: `Engine module has ${lineCount} lines (ceiling ${MAX_ENGINE_LINES}); mixing responsibilities obscures state ownership and change impact. Extract a cohesive subsystem with an explicit interface.`,
      });
    }
  }

  // Undeclared free-variable check on engine/service modules.
  if (isNoUndefTarget(norm)) {
    findings.push(...checkNoUndef(ast, norm));
  }

  const checkWallClock = hot && !HOT_WALL_CLOCK_ALLOWLIST.has(norm);
  walkASTScoped(ast, null, null, 0, false, umdFns, aliases, (node, parent, key, fnDepth, inAsyncFn, enclosing) => {
    // Tier 1: Zero JSON / structuredClone anywhere in hot simulation/tactical/replay modules.
    if (hot) {
      if (node.type === "Identifier" && BANNED_HOT_GLOBALS.has(node.name) && isValueReferenceIdentifier(node, parent, key)) {
        push(node, "hot-no-json-or-clone",
          `Hot module references \`${node.name}\`. ${HOT_COPY_RATIONALE}`);
      } else if (node.type === "MemberExpression" && isGlobalObject(node.object)) {
        const name = propName(node);
        if (BANNED_HOT_GLOBALS.has(name)) {
          push(node, "hot-no-json-or-clone",
            `Hot module accesses \`${name}\` via a global object. ${HOT_COPY_RATIONALE}`);
        }
      }
      if (node.type === "CallExpression") {
        const helper = aliases.deepCloneOf(node.callee);
        if (helper && !HOT_DEEP_CLONE_ALLOWLIST.get(norm)?.has(enclosing))
          push(node, "hot-no-deep-clone", `\`${helper}\` traverses and allocates for the entire value. ${HOT_COPY_RATIONALE}`);
      }
    }

    // Tier 1b: Deterministic hot simulation modules must not read wall-clock time (`Date.now`, `performance.now`, `new Date`)
    // inside synchronous simulation logic (only async cooperative-yield pumps may check wall-clock slice budgets).
    if (checkWallClock && !inAsyncFn) {
      if (node.type === "CallExpression") {
        const callee = unwrapChain(node.callee);
        if (callee && callee.type === "MemberExpression" && propName(callee) === "now") {
          const obj = unwrapChain(callee.object);
          const objName = obj && obj.type === "Identifier" ? obj.name
            : (obj && obj.type === "MemberExpression" && isGlobalObject(obj.object) ? propName(obj) : null);
          if (objName === "Date" || objName === "performance") {
            push(node, "no-hot-date-now",
              `\`${objName}.now()\` makes synchronous outcomes depend on machine speed and scheduling. Use the simulation epoch.`);
          }
        }
      } else if (node.type === "NewExpression") {
        const callee = unwrapChain(node.callee);
        const isDateCtor = (callee && callee.type === "Identifier" && callee.name === "Date") ||
          (callee && callee.type === "MemberExpression" && isGlobalObject(callee.object) && propName(callee) === "Date");
        if (isDateCtor) {
          push(node, "no-hot-date-now",
            "`new Date()` can introduce wall-clock values into deterministic state. Use or pass the simulation epoch.");
        }
      }
    }

    // Tier 2: Repo-wide ban on JSON.parse(JSON.stringify(...)) round-trip cloning (including single-hop vars/wrappers).
    if (isJSONMethodCall(node, "parse") && node.arguments.length > 0 &&
        containsJSONStringify(node.arguments[0], aliases)) {
      push(node, "no-json-roundtrip-clone",
        "JSON round-trip cloning traverses the value twice and silently changes unsupported values. Borrow read-only data or copy the needed fields at the ownership boundary.");
    }

    // Tier 3: Repo-wide encapsulation of receivedIntel, contacts, contactAliases, and retiredContacts mutations.
    if (!owner) {
      if (node.type === "AssignmentExpression") {
        const target = intelMutationTarget(node.left, aliases);
        if (target) {
          push(node, "no-direct-intel-mutation",
            `Direct assignment to \`${target}\` skips evidence revisions and leaves published pictures stale. Use Fleet.setContact, Fleet.setAlias, or Fleet.storeContact.`);
        }
      } else if (node.type === "UnaryExpression" && node.operator === "delete") {
        const target = intelMutationTarget(node.argument, aliases);
        if (target) {
          push(node, "no-direct-intel-mutation",
            `Direct deletion from \`${target}\` leaves published pictures stale by skipping evidence revisions. Use Fleet.deleteContact or Fleet.setAlias.`);
        }
      } else if (node.type === "CallExpression") {
        const callee = unwrapChain(node.callee);
        if (callee.type === "MemberExpression") {
          const method = propName(callee);
          if (callee.object.type === "Identifier" && callee.object.name === "Object" &&
              (method === "assign" || method === "defineProperty" || method === "defineProperties") && node.arguments.length > 0) {
            const target = isIntelContainer(node.arguments[0], aliases);
            if (target) {
              push(node, "no-direct-intel-mutation",
                `Direct \`Object.${method}\` on \`${target}\` skips evidence revisions and leaves cached views stale. Update it through the owning Fleet helper.`);
            }
          } else if (callee.object.type === "Identifier" && callee.object.name === "Reflect" &&
              (method === "set" || method === "deleteProperty" || method === "defineProperty") && node.arguments.length > 0) {
            const target = isIntelContainer(node.arguments[0], aliases);
            if (target) {
              push(node, "no-direct-intel-mutation",
                `Direct \`Reflect.${method}\` on \`${target}\` skips evidence revisions and leaves cached views stale. Update it through the owning Fleet helper.`);
            }
          } else if (ARRAY_MUTATORS.has(method)) {
            const target = isIntelContainer(callee.object, aliases);
            if (target) {
              push(node, "no-direct-intel-mutation",
                `Direct \`${target}.${method}(...)\` rewrites shared intel without invalidating published views. Use the owning Fleet helper.`);
            }
          }
        }
      }
    }

    // Tier 4: Live simulation engine modules (Layers 0..4, 6; fail-closed) must not directly
    // read, destructure, or construct `.receivedIntel` or `.contactAliases` outside `Fleet.*`.
    if (liveSim && !owner) {
      if (node.type === "MemberExpression") {
        const name = propName(node);
        const isPacketIntelligence = name === "contactAliases" && node.object && node.object.type === "MemberExpression" && propName(node.object) === "intelligence";
        if (name === "receivedIntel" || (name === "contactAliases" && !isPacketIntelligence)) {
          push(node, "no-unowned-intel-access",
            `Direct \`.${name}\` access bypasses receiver scoping and can select stale or another hull's evidence. Use the Fleet.* accessors.`);
        }
      } else if (node.type === "ObjectPattern") {
        for (const prop of node.properties) {
          const k = staticPropertyKey(prop);
          if (k === "receivedIntel" || k === "contactAliases") {
            push(prop, "no-unowned-intel-access",
              `Destructuring \`${k}\` bypasses receiver scoping and can select stale or another hull's evidence. Read through the Fleet.* accessors.`);
          }
        }
      } else if (node.type === "ObjectExpression") {
        for (const prop of node.properties) {
          const k = staticPropertyKey(prop);
          if (k === "receivedIntel" || k === "contactAliases") {
            push(prop, "no-unowned-intel-access",
              `Building \`{ ${k}: ... }\` outside its owner can omit revision and receiver metadata. Create it through the Fleet.* helpers.`);
          }
        }
      }
    }

    // Tier 5: Repo-wide ban on duplicate object literal keys (catches silent shadowing).
    if (node.type === "ObjectExpression" && node.properties.length > 1) {
      const seen = new Map();
      for (const prop of node.properties) {
        if (prop.type !== "Property") continue;
        const k = staticPropertyKey(prop);
        if (k === null) continue;
        const prev = seen.get(k);
        if (prev) {
          const getterSetterPair = (prev.kind === "get" && prop.kind === "set") || (prev.kind === "set" && prop.kind === "get");
          if (!getterSetterPair) {
            push(prop, "no-duplicate-object-keys",
              `Duplicate object key \`${k}\` silently discards the value from line ${prev.loc.start.line}. Remove or rename one definition.`);
          }
        } else {
          seen.set(k, prop);
        }
      }
    }

    // Tier 6: No runtime inline `require("./...")` inside hot engine function bodies.
    if (hot && fnDepth > 0) {
      const target = rawRelativeRequire(node);
      if (target) {
        push(node, "no-inline-require",
          `Inline \`require("${target}")\` adds per-call lookup overhead and can hide dependencies from browser bundles. Hoist it to module scope or the UMD prologue.`);
      }
    }
  });

  return findings;
}

function extractLocalRequires(ast, root, relFile) {
  const refs = [];
  const missing = [];
  const empty = new Set();
  walkAST(ast, null, null, 0, empty, node => {
    const spec = rawRelativeRequire(node);
    if (!spec) return;
    const resolved = resolveRelativeTarget(root, relFile, spec);
    if (resolved) refs.push({ target: resolved, spec, node });
    else missing.push({ spec, node });
  });
  return { refs, missing };
}

function findDependencyCycles(graph) {
  let idx = 0;
  const stack = [], onStack = new Set(), index = new Map(), low = new Map(), sccs = [];
  function strong(v) {
    index.set(v, idx); low.set(v, idx); idx++;
    stack.push(v); onStack.add(v);
    for (const w of graph.get(v) || []) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) sccs.push(comp.sort());
    }
  }
  for (const v of [...graph.keys()].sort()) {
    if (!index.has(v)) strong(v);
  }
  return sccs;
}

function extractServerAssets(root) {
  const serverPath = path.join(root, "game-server.cjs");
  if (!fs.existsSync(serverPath)) return null;
  const ast = parseJS(fs.readFileSync(serverPath, "utf8"), "game-server.cjs");
  for (const stmt of ast.body) {
    if (stmt.type !== "VariableDeclaration") continue;
    for (const decl of stmt.declarations) {
      if (decl.id.type === "Identifier" && decl.id.name === "ASSETS" && decl.init && decl.init.type === "ArrayExpression") {
        const list = [];
        for (const el of decl.init.elements) {
          const s = staticString(el);
          if (s) list.push(s);
        }
        return { list, node: decl.init };
      }
    }
  }
  return null;
}

// Verify every `ctx.<prop>` read in extracted `create(ctx, deps)` sub-modules is actually
// provided onto `ctx` by the parent composer (or returned by a sibling sub-module assigned into `ctx`),
// and is never read synchronously at `create()` initialization time before `Object.assign(ctx, ...)`.
function lintCtxBindings(parsedFiles) {
  const findings = [];
  const empty = new Set();

  function findCreateFn(ast) {
    const umdFns = umdAllowedFunctions(ast);
    let createFn = null;
    walkAST(ast, null, null, 0, umdFns, node => {
      if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression") &&
          node.params.length >= 1 && node.params[0].type === "Identifier" && node.params[0].name === "ctx") {
        if (!createFn) createFn = node;
      }
    });
    return createFn;
  }

  function collectReturnedKeys(ast) {
    const keys = new Set();
    const createFn = findCreateFn(ast);
    if (!createFn || !createFn.body) return keys;
    function scanDirectReturns(node) {
      if (!node || typeof node !== "object") return;
      if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return;
      if (node.type === "ReturnStatement") {
        if (node.argument && node.argument.type === "ObjectExpression") {
          for (const p of node.argument.properties) {
            const k = staticPropertyKey(p);
            if (k) keys.add(k);
          }
        }
        return;
      }
      for (const k of Object.keys(node)) {
        if (k === "start" || k === "end" || k === "loc" || k === "range" || k === "type") continue;
        const child = node[k];
        if (Array.isArray(child)) {
          for (const item of child) if (item && typeof item.type === "string") scanDirectReturns(item);
        } else if (child && typeof child.type === "string") {
          scanDirectReturns(child);
        }
      }
    }
    scanDirectReturns(createFn.body);
    return keys;
  }

  for (const [parentFile, children] of CTX_FACTORY_PARENTS.entries()) {
    const parentAst = parsedFiles.get(parentFile);
    if (!parentAst) continue;
    const provided = new Set();
    // Collect all keys assigned into `ctx` / `captainCtx` via `Object.assign(ctx, ...)`
    walkAST(parentAst, null, null, 0, empty, node => {
      if (node.type === "CallExpression") {
        const callee = unwrapChain(node.callee);
        if (callee.type === "MemberExpression" && callee.object.type === "Identifier" &&
            callee.object.name === "Object" && propName(callee) === "assign" && node.arguments.length >= 2) {
          const target = node.arguments[0];
          if (target.type === "Identifier" && /ctx/i.test(target.name)) {
            for (const arg of node.arguments.slice(1)) {
              if (arg.type === "ObjectExpression") {
                for (const p of arg.properties) {
                  const k = staticPropertyKey(p);
                  if (k) provided.add(k);
                }
              }
            }
          }
        }
      }
    });
    for (const childFile of children) {
      const childAst = parsedFiles.get(childFile);
      if (!childAst) continue;
      for (const k of collectReturnedKeys(childAst)) provided.add(k);
    }

    // Check every `ctx.<prop>` read in each child module.
    for (const childFile of children) {
      const childAst = parsedFiles.get(childFile);
      if (!childAst) continue;
      const umdFns = umdAllowedFunctions(childAst);
      // Locate the `create(ctx, ...)` function body so we know fnDepth inside `create` vs nested functions.
      let createFn = null;
      walkAST(childAst, null, null, 0, umdFns, node => {
        if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression") &&
            node.params.length >= 1 && node.params[0].type === "Identifier" && node.params[0].name === "ctx") {
          if (!createFn) createFn = node;
        }
      });
      if (!createFn) continue;
      const allowedDepthZero = new Set([createFn]);
      walkAST(createFn.body, createFn, "body", 0, allowedDepthZero, (node, parent, key, depth) => {
        if (node.type === "MemberExpression" && node.object.type === "Identifier" && node.object.name === "ctx") {
          const prop = propName(node);
          if (!prop) return;
          const loc = node.loc && node.loc.start ? node.loc.start : { line: 1, column: 0 };
          if (!provided.has(prop)) {
            findings.push({
              file: childFile, line: loc.line, column: loc.column + 1, rule: "ctx-binding-complete",
              message: `Unbound \`ctx.${prop}\` becomes undefined and can crash an untested branch. Wire it in \`${parentFile}\` or export it from the owning sibling factory.`,
            });
          }
          // Synchronous top-level read inside create(ctx) runs before parent calls Object.assign(ctx, ...)!
          if (depth === 0) {
            findings.push({
              file: childFile, line: loc.line, column: loc.column + 1, rule: "ctx-binding-complete",
              message: `Synchronous top-level read of \`ctx.${prop}\` inside create(ctx) sees undefined before \`${parentFile}\` populates it. Defer the read until after factory wiring.`,
            });
          }
        }
      });
    }
  }
  return findings;
}

function lintArchitectureAndManifests(root, parsedFiles) {
  const findings = [];
  const graph = new Map();
  const edgeNodes = new Map();

  for (const [rel, ast] of parsedFiles.entries()) {
    const { refs, missing } = extractLocalRequires(ast, root, rel);
    for (const m of missing) {
      const loc = m.node && m.node.loc && m.node.loc.start ? m.node.loc.start : { line: 1, column: 0 };
      findings.push({
        file: rel, line: loc.line, column: loc.column + 1, rule: "missing-local-import",
        message: `Local require("${m.spec}") fails module loading because it resolves to no file. Correct the path or supply the missing module.`,
      });
    }
    const deps = new Set();
    for (const ref of refs) {
      if (ref.target.endsWith(".json")) continue;
      deps.add(ref.target);
      if (!edgeNodes.has(`${rel}->${ref.target}`)) edgeNodes.set(`${rel}->${ref.target}`, ref.node);
    }
    graph.set(rel, [...deps].sort());
  }

  // Tier 7: Fail-closed layer coverage — every root `.js`/`.cjs` file MUST be assigned a layer.
  for (const rel of parsedFiles.keys()) {
    if (rel.includes("/")) continue;
    if (!MODULE_LAYERS.has(rel)) {
      findings.push({
        file: rel, line: 1, column: 1, rule: "unlayered-module",
        message: `Unlayered module \`${rel}\` would escape dependency-direction checks. Assign its owner layer in MODULE_LAYERS.`,
      });
    }
  }

  // Tier 8: Zero dependency cycles (Tarjan SCC across all local JS/CJS modules).
  for (const cycle of findDependencyCycles(graph)) {
    findings.push({
      file: cycle[0], line: 1, column: 1, rule: "no-dependency-cycle",
      message: `Dependency cycle can expose partially initialized exports: ${cycle.join(" -> ")} -> ${cycle[0]}. Extract shared code into a lower layer or pass the dependency explicitly.`,
    });
  }

  // Tier 9: Declarative architectural layer hierarchy (lower layers cannot depend on higher layers).
  for (const [from, deps] of graph.entries()) {
    const fromLayer = MODULE_LAYERS.get(from);
    if (fromLayer === undefined) continue;
    for (const to of deps) {
      const toLayer = MODULE_LAYERS.get(to);
      if (toLayer === undefined) continue;
      if (toLayer > fromLayer) {
        const node = edgeNodes.get(`${from}->${to}`);
        const loc = node && node.loc && node.loc.start ? node.loc.start : { line: 1, column: 0 };
        findings.push({
          file: from, line: loc.line, column: loc.column + 1, rule: "layer-boundary",
          message: `\`${from}\` (layer ${fromLayer}) requires higher-layer \`${to}\` (layer ${toLayer}), coupling the lower layer to its callers. Move the shared primitive down or inject the dependency.`,
        });
      }
    }
  }

  // Tier 10: Factory `ctx.<prop>` binding completeness & deferred-read verification.
  findings.push(...lintCtxBindings(parsedFiles));

  // Tier 11: Build manifest completeness (`game-server.cjs` ASSETS) & HTML `<script>` topological order.
  const assetsInfo = extractServerAssets(root);
  const assetSet = assetsInfo ? new Set(assetsInfo.list) : null;
  if (assetsInfo) {
    for (const name of assetsInfo.list) {
      if (!fs.existsSync(path.join(root, name))) {
        findings.push({
          file: "game-server.cjs", line: assetsInfo.node.loc.start.line, column: 1, rule: "build-manifest-complete",
          message: `ASSETS references missing file \`${name}\`, so the build manifest cannot package it. Restore the file or correct the entry.`,
        });
      }
    }
    const closure = new Set();
    const queue = MANIFEST_ENTRYPOINTS.filter(e => graph.has(e));
    for (const entry of queue) closure.add(entry);
    while (queue.length) {
      const cur = queue.shift();
      for (const dep of graph.get(cur) || []) {
        if (!closure.has(dep)) { closure.add(dep); queue.push(dep); }
      }
    }
    for (const dep of [...closure].sort()) {
      if (!assetSet.has(dep)) {
        findings.push({
          file: "game-server.cjs", line: assetsInfo.node.loc.start.line, column: 1, rule: "build-manifest-complete",
          message: `Missing transitive dependency \`${dep}\` leaves replay/archive builds unable to load the engine. Add it to game-server.cjs ASSETS.`,
        });
      }
    }
  }

  // Extract browser-required UMD `.js` dependencies (`node ? require("./x.js") : root.<Global>`
  // inside each UMD wrapper header, excluding Node-only `node ? require("./x.js") : null` branches).
  const browserRequiredDeps = new Map();
  const isRootGlobalMember = node => {
    node = unwrapChain(node);
    return !!node && node.type === "MemberExpression" && node.object.type === "Identifier" &&
      (node.object.name === "root" || GLOBAL_NAMES.has(node.object.name));
  };
  for (const [relFile, ast] of parsedFiles.entries()) {
    const reqs = new Set();
    const umdFns = umdAllowedFunctions(ast);
    if (umdFns.size > 0) {
      for (const stmt of ast.body) {
        if (stmt.type !== "ExpressionStatement") continue;
        const expr = stmt.expression;
        if (!expr || expr.type !== "CallExpression" || !umdFns.has(expr.callee)) continue;
        // Walk only the UMD wrapper header function body (not the inner factory body).
        const headerFn = expr.callee;
        const innerFactories = new Set(expr.arguments.filter(a => a.type === "FunctionExpression" || a.type === "ArrowFunctionExpression"));
        (function scanHeader(node) {
          if (!node || typeof node !== "object" || innerFactories.has(node)) return;
          if (node.type === "ConditionalExpression") {
            const cSpec = rawRelativeRequire(node.consequent);
            if (cSpec && isRootGlobalMember(node.alternate)) {
              const target = resolveRelativeTarget(root, relFile, cSpec);
              if (target && target.endsWith(".js")) reqs.add(target);
            }
            const aSpec = rawRelativeRequire(node.alternate);
            if (aSpec && isRootGlobalMember(node.consequent)) {
              const target = resolveRelativeTarget(root, relFile, aSpec);
              if (target && target.endsWith(".js")) reqs.add(target);
            }
          }
          for (const k of Object.keys(node)) {
            if (k === "start" || k === "end" || k === "loc" || k === "range" || k === "type") continue;
            const child = node[k];
            if (Array.isArray(child)) {
              for (const item of child) if (item && typeof item.type === "string") scanHeader(item);
            } else if (child && typeof child.type === "string") {
              scanHeader(child);
            }
          }
        })(headerFn.body);
      }
    }
    browserRequiredDeps.set(relFile, reqs);
  }

  // Verify every root HTML `<script src="...">` exists on disk, includes all transitive
  // UMD browser-required `.js` dependencies (`html-missing-script`), and loads strictly
  // AFTER all of its transitive browser-compatible `.js` dependencies (`html-script-order`).
  const NODE_ONLY_JS_DEPS = new Set(["combat-checkpoint.js"]);
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
    const html = fs.readFileSync(path.join(root, entry.name), "utf8");
    const lines = html.split("\n");
    const scriptOrder = [];
    const seenIndex = new Map();
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i].matchAll(/<script\s+[^>]*src=["']([^"']+)["']/g)) {
        const src = m[1];
        if (/^https?:\/\//i.test(src)) continue;
        const clean = src.replace(/^\//, "").split("?")[0];
        const col = (m.index || 0) + 1;
        if (!fs.existsSync(path.join(root, clean))) {
          findings.push({
            file: entry.name, line: i + 1, column: col, rule: "build-manifest-complete",
            message: `Script \`${src}\` does not exist, so the browser cannot initialize it. Correct the script URL or restore the asset.`,
          });
          continue;
        }
        seenIndex.set(clean, scriptOrder.length);
        scriptOrder.push({ file: clean, line: i + 1, col });
      }
    }
    // Check transitive UMD browser-required `.js` dependency presence AND load order.
    for (let idx = 0; idx < scriptOrder.length; idx++) {
      const { file, line, col } = scriptOrder[idx];
      if (!graph.has(file)) continue;
      // 1) Presence check for required browser UMD dependencies.
      const seenReq = new Set([file]);
      const reqQ = [...(browserRequiredDeps.get(file) || [])];
      while (reqQ.length) {
        const dep = reqQ.shift();
        if (seenReq.has(dep) || dep.endsWith(".cjs") || NODE_ONLY_JS_DEPS.has(dep)) continue;
        seenReq.add(dep);
        if (!seenIndex.has(dep)) {
          findings.push({
            file: entry.name, line, column: col, rule: "html-missing-script",
            message: `\`${file}\` can read an undefined browser dependency \`${dep}\`. Load the dependency in a script tag before it.`,
          });
        }
        for (const next of browserRequiredDeps.get(dep) || []) {
          if (!seenReq.has(next)) reqQ.push(next);
        }
      }
      // 2) Order check for all present transitive `.js` dependencies.
      const visited = new Set([file]);
      const q = [...(graph.get(file) || [])];
      while (q.length) {
        const dep = q.shift();
        if (visited.has(dep) || dep.endsWith(".cjs") || NODE_ONLY_JS_DEPS.has(dep)) continue;
        visited.add(dep);
        if (seenIndex.has(dep) && seenIndex.get(dep) > idx) {
          findings.push({
            file: entry.name, line, column: col, rule: "html-script-order",
            message: `\`${file}\` runs before \`${dep}\` initializes its browser exports (line ${scriptOrder[seenIndex.get(dep)].line}). Move the dependency's script tag first.`,
          });
        }
        for (const next of graph.get(dep) || []) {
          if (!visited.has(next)) q.push(next);
        }
      }
    }
  }

  return findings;
}

function collectFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, base, out);
    else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".cjs"))) {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

function lintFile(absPath, root = ROOT) {
  const relPath = path.relative(root, absPath).split(path.sep).join("/");
  return lintSource(fs.readFileSync(absPath, "utf8"), relPath);
}

function lintRepo(root = ROOT) {
  const files = collectFiles(root).sort();
  const findings = [];
  const parsedFiles = new Map();
  for (const rel of files) {
    const norm = rel.split(path.sep).join("/");
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    const ast = parseJS(source, norm);
    findings.push(...lintSource(source, norm, ast));
    parsedFiles.set(norm, ast);
  }
  findings.push(...lintArchitectureAndManifests(root, parsedFiles));
  return { files, findings, parser: "acorn" };
}

if (require.main === module) {
  const { files, findings, parser } = lintRepo(ROOT);
  const hotCount = files.filter(isHotModule).length;
  if (findings.length) {
    for (const f of findings) {
      process.stderr.write(`${f.file}:${f.line}:${f.column} [${f.rule}] ${f.message}\n`);
    }
    process.stderr.write(`\nStructural lint failed: ${findings.length} violation(s) across ${files.length} files (${hotCount} Tier-1 hot modules, parser=${parser}).\n`);
    process.exit(1);
  }
  process.stdout.write(`Structural lint passed: 0 violations across ${files.length} files (${hotCount} Tier-1 hot modules, 0 cycles, parser=${parser}).\n`);
}

module.exports = {
  NON_HOT_JS_FILES,
  HOT_CJS_FILES,
  INTEL_OWNER_FILES,
  MODULE_LAYERS,
  CTX_FACTORY_PARENTS,
  MAX_ENGINE_LINES,
  MANIFEST_ENTRYPOINTS,
  isHotModule,
  isIntelOwner,
  isLiveSimEngine,
  findDependencyCycles,
  lintSource,
  lintFile,
  lintRepo,
};
