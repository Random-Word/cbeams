# Tactics lab

Compare paid fleets, deterministic captain programs and engagement geometry with the ordinary combat engine. Runs require no model provider. Read the [starter findings](lessons.md) before treating a short duel as fleet doctrine.

## Run a hypothesis

```sh
mkdir -p .test-work
node tactics-lab.cjs example > .test-work/hypothesis.json
node tactics-lab.cjs validate --spec .test-work/hypothesis.json
node tactics-lab.cjs run --spec .test-work/hypothesis.json \
  --out .test-work/hypothesis-001 --workers 2 --format both
node tactics-lab.cjs read --dir .test-work/hypothesis-001 --offset 0 --limit 2
node tactics-lab.cjs verify --dir .test-work/hypothesis-001 --index 0
```

Choose a new output directory for each run. The runner refuses an existing directory and keeps failed-job records. `verify` reruns one engagement against its captured source and compares the ordinary command transcript and deterministic combat metrics. It checks source, Node and Acorn identities and retained metric/command digests. This is a metric-replay check, not a complete-world proof or gameplay recovery.

Run the five starter comparisons:

```sh
node tactics-lab-starter.cjs --out .test-work/starter-001 --workers 2
```

The starter uses two variants per hypothesis and eight paired seeds: 80 engagements, each with a 120-second simulated horizon. Its explicit rules-v19 controls stay separate from the current rules-v20 default.

## Spec

`example` emits a complete JSON spec. Its main fields:

| Field | Meaning |
|---|---|
| `version`, `id`, `hypothesis` | `1`, a lowercase slug, and optional question, up to 1000 characters |
| `seeds` | 1–32 distinct unsigned 32-bit seeds; default `[1573]` |
| `case.rulesVersion` | Ordinary rules 17–21; omission selects the engine's current default |
| `case.duration` | 60–600 simulated seconds, in multiples of 60; default 120 |
| `case.geometry` | `range`, `bearing`, `relativeVelocity:{x,y}`, `layer`, `spacing`, optional `body` |
| `case.sides.a`, `.b` | Each has `fleet`, optional `budget` and default `intent` |
| `fleet[]` | `id`, `modules:{drive:4,sensor:2,laser:2,shield:2}`, optional `systems`, `captain`, `intent` |
| `variants[]` | Optional `{id,patch}` entries; object patches merge, arrays replace |
| `sweep[]` | Optional `{path,values}` axes, for example `sides.a.fleet.0.systems.shield.width` |

Use the real module catalogue and ordinary system/captain schemas. The lab rejects unknown fields, invalid hardware/settings and model/watch programs. You can install deterministic presets, prepared responses and named JavaScript doctrines through each hull's `captain` object. Captain code receives the existing receiver-local packet, with the engine's authority and fuel checks.

Each side's allowance is 25–300 points, in steps of five. Omission rounds actual purchases up to a legal allowance. The lab records both allowance and spending and permits unspent points; it never invents or scales hardware to fill an allowance. Compare equal spending when testing organization alone.

Geometry uses kilometres and km/s in the selected layer, and radians for angles. A sits opposite B along `bearing`; the relative velocity is B minus A in map axes. `spacing` sets within-fleet offsets. Default range is 1200 km, bearing 0, spacing 20 km, layer 0 and zero relative velocity. The lab sets initial conditions before any photons, then uses ordinary physics and source history.

For nearby public terrain, use layer 0 and:

```json
{"body":{"id":"planet-4-moon-1","altitude":1000,"bearing":1.5707963267948966}}
```

This places the formation midpoint above the named body's surface and adds its public orbital velocity. The runner rejects initial surface intersections and speeds above the ordinary limit. Gravity, collisions, sensor occlusion and captain surface avoidance remain active.

### Commander intents

Each hull can override its side's intent:

```json
{"mode":"kite","range":1000,"power":0.2,"maxAge":15}
```

Both commanders read their private observations at the same paused boundary, then issue ordinary commands at 60-second intervals. They choose the nearest fresh delivered same-layer track, or a delivered bearing when no ranged track exists. They receive no truth positions or opposing orders.

* `hold`: preserve standing orders; this does not brake an existing velocity.
* `approach`: burn toward the estimate until its delivered range meets `range`, then coast. A bearing can direct an approach.
* `withdraw`: burn away from the estimate or bearing.
* `kite`: burn away below `range`, approach above `1.1 * range`, and coast between. Without range, coast.

Without a usable contact or operational drive, the commander preserves standing orders. Default power is 1 and maximum evidence age is 15 seconds. These simple controllers have no interception solver or continuous range guarantee. Captains can react between commander boundaries through the existing receiver-local machinery.

## Results and AI calls

An AI can write a spec, call `validate`, call `run`, then page through `read`. CLI stdout stays within 16 KiB, including `--format both`; pages contain at most four variants. Use `--offset` and `--limit` to follow `next`. A larger response fails with an explicit size error; the runner retains the full artifacts. `validate` reports variant/seed counts without running combat. `--timeout-ms` bounds each engagement's wall time, default 60000, maximum 300000.

```js
const Lab = require("./tactics-lab.cjs");
const report = await Lab.run(spec, {
  out: ".test-work/library-001", workers: 2, timeoutMs: 60000
});
console.log(Lab.compact(Lab.page(report, 0, 2)));
```

The library returns a full report, capped at 2 MiB. Use `page` and `compact` before handing results to an AI context. Other exports include `validateSpec`, `verify` and `markdown`.

The runner limits concurrency to the requested worker count, available CPUs and eight processes. Each worker uses `--max-old-space-size=1024`; RSS and other allocations can exceed that old-space allowance. This is a concurrency budget, not a total-RSS guarantee or a general performance acceptance benchmark.

Each run retains:

* `spec.json`, `normalized.json`, `source/` and its SHA-256 manifest.
* `engagements/N.json`: exact ordinary commands, configuration, seed and metrics or a bounded failure.
* `results.json` and `results.md`: per-seed facts and variant summaries.

The starter adds `suite-results.json`. Keep run directories beneath this checkout so captured workers can resolve Acorn through its `node_modules`. Verification requires the recorded Node version and parser digest. Preserve these files if you want to verify a reported result later.

### Metric meanings

The lab stops at its combat horizon or total hardware destruction of either fleet. It uses the existing casualty ledger and purchase-point scoring, excluding warhead purchase points. Opposing losses include terrain casualties; the score does not establish firing attribution. The lab bypasses Relic Run's objective/mobility end conditions only for explicitly marked laboratory worlds. A lab win does not establish a Relic Run victory.

The report includes win rate, opposing points destroyed, own losses, first laser shot, first delivered ranged track, first track available to all initially laser-equipped hulls, damaging-pulse rate and hull survival. Per-hull shot/loss/track summaries help distinguish a sensor picket's early detection from its gunships' later received tracks. Shot/hit fields cover laser pulses; other damage still contributes to casualty points.

A damaging hit means a unique pulse that damaged opposing hull hardware. Shield-only interception does not count. Track timing uses the existing half-second tactical sampling and delivered evidence, including ordinary relays and v20 contact bubbles. Event-time and hit-rate means condition on observed events; JSON `n` reports that denominator. A side that never fires has `null` first-shot time and hit rate.

Win intervals use 95% Wilson bounds. Other means use seed-level Student-t intervals; one observation has no interval. A small or zero-variance sample cannot prove tactical equivalence. Variants share paired seeds, but the report does not perform paired significance tests. Failed/timed-out jobs remain incomplete and outside completed-game denominators.

`wallMs` measures fixture creation plus simulation per engagement. It excludes process startup/source capture; `wallSeconds` measures batch execution and artifact publication after capture. Concurrent processes compete for CPU. Early fleet destruction shortens runs, so compare simulated duration as well as residence.

Captain fallbacks remain visible through `captainDiagnostics`, with counts and first/last epochs. Losing the last installed weapon can invalidate a continuing weapon doctrine; the engine retains standing orders and emits its ordinary diagnostic.

## Applicability

These are short combat fixtures with public initial geometry, no provider planning cost and post-run operator metrics. They omit route choice, relic extraction and strategic fleet coordination. The starter's narrow-shield trial uses an unarmed stationary defender to isolate protection; its losing material score does not negate survival.

Current runtime already rejects laser fire beyond pulse reach. Do not teach the historical “early fire wastes pulses” observation as a current mechanic without reproducing it. Probe spacing can alter a fight, but aggregate outcomes do not attribute particular pulses to an unresolved probe return. Broaden geometry and seeds, and inspect retained evidence, before adding player-facing advice.

## Tests

```sh
node --test tests/tactics-lab.test.cjs tests/captain-doctrine.test.cjs \
  tests/captain-safety.test.cjs tests/end-conditions.test.cjs
node --test tests/*.test.cjs
```
