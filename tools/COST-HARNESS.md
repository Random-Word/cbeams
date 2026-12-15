# Ordinary-engine cost harness

```sh
node tools/cost-harness.cjs --suite quick --out .test-work/cost-harness/quick-1
node tools/cost-harness.cjs --suite sweep --out .test-work/cost-harness/sweep-1
node tools/cost-harness.cjs --suite age --out .test-work/cost-harness/age-1
node tools/cost-harness.cjs --suite soak --out .test-work/cost-harness/soak-1
node tools/cost-harness.cjs --suite age --bare --out .test-work/cost-harness/age-bare
node tools/cost-harness.cjs --suite soak --bare --out .test-work/cost-harness/soak-bare
node tools/cost-fixtures.cjs --out .test-work/cost-fixtures
node tools/cost-harness.cjs --suite relic-late --bare --out .test-work/cost-harness/relic-bare
node tools/cost-harness.cjs --suite relic-late --bare --profile --out .test-work/cost-harness/relic-profile
node tools/cost-harness.cjs --suite relic-combat --bare --out .test-work/cost-harness/combat-bare
node tools/cost-harness.cjs --suite pattern-sortie --out .test-work/cost-harness/quarter-hour-sorties
node tools/cost-harness.cjs --suite pattern-engagement --out .test-work/cost-harness/engagement-sorties
node tools/cost-harness.cjs --compare BASE/report.json CANDIDATE/report.json
node --test tests/cost-harness.test.cjs
```

The synthetic suites need no server, browser, AI provider or saved archive.
`relic-late` and `relic-combat` need the generated fixtures described below.
Output directories must be inside the current checkout.
`--bare` disables both the counter loader and allocation sampling for any suite;
use these timings as primary, and instrumented runs for allocation/work attribution.
Existing reports are not overwritten. Suites are sequential, in dedicated child
processes, to avoid parallel benchmark contention. Each job persists its accepted
windows before the next advance; crashes/budgets retain those rows and stderr.
Completion is reconciled from the atomically published result/progress files,
not solely from an IPC message that may still be draining when the child exits.
`report.json` is the full result; `summary.md` is the short table.

## Routine computation checks

Run `node --test --test-concurrency=2 tests/computation-perf-coverage.test.cjs`
for four 600-second windows of seeded, exact-budget 28-hull Relic Run, private
observation and browser planning payload budgets, and Skirmish v3's heuristic
first turn. The Relic Run fixture measures rule lookups/rebuilds and shared cone
solves; it also checks warm lookup work in retained spans on both sides of a
gateway. These are CI regression alarms, not match limits or paired benchmarks.

Set `CBEAMS_FULL_COMPUTATION_COVERAGE=1` to also run the slower inspector
inventory of named computations. It runs separately from the wall-time
measurements, since precise call counting changes runtime costs.

## Repeating on another branch

Copy/cherry-pick `tools/cost-*.cjs`, this document and the focused test onto that
branch. Carry the generated job's **commands.json**, not a planning checkpoint.

```sh
node tools/cost-harness.cjs --suite age \
  --log .test-work/reference-commands.json \
  --until 240 --out .test-work/cost-harness/candidate-age
```

The versioned portable JSON contains seed 1573, relic seed 73, explicit creation
options, frozen fleets/plans, optional explicit initial poses, and each accepted
boundary's two sealed commands and resulting time/turn. The controller uses only
public site geometry and own delivered hardware. No captain providers are used;
nonempty recorded captain results are rejected, not silently discarded.
An optional `pendingBoundary` records the next sealed inputs **before**
advancing, even if that attempt crashes. It has no claimed accepted time or
outcome. Replay consumes recorded commands without regenerating them. Missing commands or
changed accepted epochs fail explicitly. A log exhausted by an OOM is a valid
partial prefix, not authority to generate its missing commands. Explicit
`--extend-log` replays that prefix (including any pending attempt), then allows
the same deterministic controller to record **new** commands from the candidate's
own observations. Results distinguish replayed from generated boundaries; this
is not an identical-input comparison beyond the original prefix. `--until SEC`
bounds the requested horizon (the last 60-second decision may overshoot it); a
boundary within 1 µs of SEC (float step-sum drift) counts as reaching it.
Source and whole-log
digests accompany results; no checkpoint layout/build identity is required.
Artifact files use atomic rename, not a power-loss/fsync durability proof.
`--rules 20` permits a future supporting engine to generate v20 logs; replay always
retains the input log's explicit rules. Cross-rules comparisons are not fidelity
comparisons.

## Fixtures and scope

### Tactical sortie

`pattern-sortie` runs five rotating baseline/manual/pattern triplets at 28 and
64 hulls, each arm in a fresh process. Both sides spend 125 points. The maximum
four-drive-picket fixture spends four points per picket: `floor(125 / 4) = 31`
pickets plus the one-point carrier make 32 hulls per side, or 64 total for
this kit. This is not a game hull limit. Side A uses that exact composition;
side B retains a capture hull and a two-drive remainder alongside 30 pickets
so the game can continue. Each timed quiet strategic window is 600 seconds
after aging the carrier for 1,800 seconds with ordinary standing orders.
The baseline does the equivalent split before timing; the manual and pattern
arms launch the same four hulls inside the window. Timing includes apply,
advance, and both commander observations, not HTTP, saves, or deployment.
Metrics are enabled, without profiling or allocation sampling. `splitMs`
times the four physical splits only; `projectionSplitMs` is separate.
`report.json` lists the five samples and their medians for each arm.

`pattern-engagement` uses the same paired design and timing scope, but brings
one opposing four-drive hull within sensor range and warms the tactical runner
before timing. At 28 hulls, the encounter starts at 225 km with passive
sensing. At 64 hulls it starts at 90 km with a carrier sensor replacing two
drives on a support hull; the budget and hull count remain unchanged. All arms
start with the four detached pickets already on
station. The baseline then coasts at those offsets; manual and pattern use
the same native station commands, with a reviewed local doctrine only in the
pattern arm. The 28-hull doctrine points deceivers outward (manual and baseline
use equivalent fixed headings); at 64 hulls it watches for loss of drives.
The worker requires 600 accepted tactical seconds, reachable delivered enemy
tracks and all four pickets within station tolerance at both ends, and a
doctrine review during the pattern window. Split and warm-up are not timed.
The hull counts use different loadouts, so the two rows do not isolate fleet
size from hardware mix. Use `--hulls 28` or `--hulls 64` to rerun one size.

`pattern-links --bare` compares manual, static and linked orders at both sizes
in five rotating triplets. The linked arm must deliver new cues during the
600 s measured window. Run `pattern-links --hulls 64 --bare --profile` separately
to capture one measured-window CPU profile each for static, linked with fixed
equipment settings, and linked with cue-driven equipment. The fixed arm still
receives and evaluates cues. Neither profile mode nor development metrics run
in the timing triplets.

`pattern-recall --baseline-root PHASE2_DIR --bare` runs five alternating pairs
at each hull count, with both engines running the same phase-2 engagement
fixture and loadout. Time 300 s with four pickets on station, then 300 s after
the commander seals real docks (phase 2) or a recall (candidate). The harness
requires all four physical merges, accepted tactical time and a released
candidate gate. Timing excludes warm-up, includes both own observations, and
runs with metrics/profiling off. The baseline uses its own source and dependencies.

Audit station allocations separately via V8 heap sampling (including objects
collected during the window). This counts observed samples below the native
station callbacks without wrapping them. A separate parity test checks 20 Hz
calling and reuse of runner-owned target/force scratch. This is not a global
allocation total or a timing sample. This
folded-layer workload does not exercise the normal-layer shared ephemeris cache.

```sh
node tools/cost-harness.cjs --suite pattern-engagement --station-audit \
  --allocation-interval 16384 --out .test-work/cost-harness/station-audit
```

### Optional JavaScript doctrine comparison

```sh
node tools/doctrine-recorded-cost.cjs --fixture .test-work/cost-fixtures \
  --out .test-work/doctrine-recorded-cost --pairs 3
node tools/doctrine-cost.cjs --out .test-work/doctrine-invocations
node tools/doctrine-profile.cjs --out .test-work/doctrine-stages.json
```

The recorded comparison uses the unchanged workers below with optional
`doctrineMode:none|evaluate-only|active`. All three install the same combined
shield-assignment/fire-priority program, cadence and authority on every surviving
armed hull (laser or warhead); `none` disables evaluation and `evaluate-only`
discards outputs. No relevant shield/laser hardware returns hold. Compilation,
delivered-view dry-run and installation are outside timing. The program has a
five-second review and 5000-fuel invocation allowance. Each workload uses three
isolated rotating triplets (none/evaluate/active, evaluate/active/none,
active/none/evaluate), recording actual simulation time, source/fixture hashes,
within-mode repeatability, errors, whole-process RSS and paired wall/CPU deltas.
The existing workers' default behavior is unchanged.

The matched-physics gate compares none/evaluate-only terminal world hashes,
excluding ship captain/captainReview, root events/turnReport bookkeeping and
captainLog.requestHash (its input includes doctrine status). Actual captain
decisions, counts and times remain included. An initial gate failure identified
only those request hashes: existing continuation results otherwise matched.
Per-root-field hashes diagnose mismatches. Hashing is streamed after timing; it
is a development comparison, not a CORE checkpoint or whole-state recovery proof.
The runtime's integrated counter covers the full direct-reflex prepass, including
cache checks, lazy projection, validation and application. It reports calls,
total microseconds and microseconds/call; clocks are disabled outside explicit
measurement. The optional non-preemptive elapsed diagnostic is off. Deterministic
fuel, not scheduling or GC pauses, decides an invocation's success.

Real doctrine writes can change combat outcomes and therefore physical work;
active measures total cost, not equal-physics kernel overhead. Evaluate-only
separates integration cost from changed-battle cost. The microbenchmark includes
structural/authority validation but excludes physical forecasts. The stage profiler instruments
boundary clocks and reports fuel bookkeeping only as a calibrated lower bound.
`--ref COMMIT` profiles historical runtime source in memory without editing it.
`tools/doctrine-workload.cjs` is a separately labelled ten-hull, 300-second
fallback, not a substitute identity for these recorded fixtures.

`tools/doctrine-performance.json` retains the historical model-captain-path
follow-up: invocation targets passed; integrated targets did not.
`tools/doctrine-reflex-performance.json` records the direct-reflex follow-up.
A `complete` comparison means measurements and repeatability/matched-physics
checks completed, not automatic performance acceptance.

### Workloads

* **Relic fixtures (`relic-combat@2`, `relic-late@2`):** generate both with
  `node tools/cost-fixtures.cjs --out .test-work/cost-fixtures` (empty directory
  inside the checkout; about five minutes). The generator plays two seeded rules20
  Relic Runs (seed322, relicSeed7, 125 points, three sites, two to win,
  fixed-planning) through the ordinary game-server HTTP API: both sides external,
  default deployment plans, builtin standing-orders captains, no providers, live
  replay and truth ledger off. Turn 0 gives every hull the public `capture-approach`
  preset; later turns continue every surviving hull. Each sealed manifest and its
  boundary save are copied before resolution. Each fixture directory has
  `fixture.json` (pins) and `provenance.json` (generator SHA-256, source commit,
  dirty flag, Node version, scenario, per-turn times/HP loss and method). Physics is
  deterministic for a given source, but the bytes are not reproducible (match IDs,
  tokens, timestamps): workers validate the save and manifest against `fixture.json`
  pins, and reports carry its hash. Regenerate after a rules or save-format change
  rather than editing saves; compare reports only with the same fixture hash.
  Keep fixtures outside Git; `--fixture DIR` selects another directory. A missing
  fixture produces an **INCOMPLETE** report with `RELIC_FIXTURE_MISSING` /
  `COMBAT_FIXTURE_MISSING`, unknown metrics and no claimed window.
  - **relic-combat:** both fleets converge on `planet-4-moon-2`; the two resolved
    turns with the largest total own-delivered module-HP loss become workloads
    `turn-N` under `relic-combat/turn-N/` (save + `sealed-manifest.json`).
    The worker stages the save in an ordinary default host (live replay on), clears
    its isolation pause and times sealed-command application + advance; acceptance
    must end at the pinned `expectedTurn`/`expectedTime`. `--workload N` selects one
    turn; budgets default to600 s wall,6144 MiB old-space,12288 MiB RSS.
  - **relic-late:** the fleets orbit separate sites without contact; the turn30
    save under `relic-late/saves/MATCH/` plus that turn's two sealed commands. The
    worker restores it with the stock host scheduling bootstrap (no live capture,
    storage or HTTP), applies the commands, resolves the600 s request with builtin
    captains and observes both sides. Ending anywhere other than the pinned
    `expectedTurn`/`expectedTime` is `RELIC_ACCEPTANCE_DIVERGED`; explicit
    `--allow-divergence` measures the actual window, labelled as divergent and not
    comparable. Defaults:240 s wall,4096 MiB old-space,6144 MiB RSS.
  `parity.json` retains exact owned poses/HP, decisions and hashes of cargo,
  final orders, each receiver's delivered snapshot and each side's complete
  observation. Captain request hashes bind packets at actual decisions.
  These are comparison evidence, not archive recovery/full-state verification.

* **quick:** stock 28-hull, 125-point skirmish-v2 at rules19, one 60-second
  decision; three processes: bare, counters only, counters + allocation sampling.
  Later jobs replay the first job's frozen log. Observation hashes must agree.
* **sweep:** 7/14/28/56 total hulls, clustered and dispersed, first 60 seconds.
  These are **synthetic skirmish deployment fixtures**, not stock spawn layouts:
  the log specifies pre-deployment positions, applied before ordinary deployment
  initializes histories. Four task forces (two per side) are separated by 1000 km,
  with 10 km internal spacing; singleton spacing is 400 km. They have roughly one
  sensor and laser per hull, three drives, plus a capture module on each side.
  Equal per-side whole-five-point budgets add leftover drives. N=7 is necessarily
  asymmetric (3/4 hulls), with more drives per hull on the smaller side.
  Existing physical laws, private sensing and command validation remain unchanged.
  Geometry can evolve after deployment; these are not constrained formations.
* **age:** stock 28-hull skirmish, continuous replay toward 660 seconds. Each actual
  accepted window is reported separately, including windows starting near
  60/180/300/600 seconds if reached. Unreached ages remain unknown.
* **soak (`engaged-soak@1`):** a long-horizon engaged fixture, continuous toward
  1350 seconds, rules 20 unless `--rules` is given, 4-hour wall and 8192 MiB RSS
  default budgets (the first run's process RSS high-water was 4035 MiB).
  The stock age fixture ends near 300 s because lasers destroy the defender's four
  capture modules. Soak keeps the stock spawn, controller and 125-point budgets but
  replaces every laser with a sensor plus a drive (3 = 2 + 1 points), and starts
  excavation at 2250 s with a 1650 s limit. The fleets enter tactical contact
  around 235 s and the attackers contest the site, so engagement persists to the
  horizon without changing physics. It measures sensing, tracking, association and
  guidance under sustained contact, **not** laser fire or damage. Windows are
  interrupt-shortened, so `summary.md` aggregates actual windows into 150 s bins
  (wall/CPU/GC/allocation per simulated second, sampled peaks, hull/contact counts).
  Any change to its composition or timeline needs a new fixture version.
  Boundary rows also hash both complete private observations, each receiver's
  delivered snapshot, recorded captain decisions and final standing orders.
  Compute these comparison hashes outside the timed interval.

Commands request 60 simulated seconds, but actual interrupts/terminal epochs are
retained, never prorated. All timing/counts cover applying both commands, engine
advance and both private observations. They exclude fixture generation, log writes,
summary/hash generation, sampler start/stop and profiler analysis. They include
the engine's own defensive operations. This is not an HTTP, recording, officer,
20 Hz flight-only, full-game, or replay benchmark. It adds no full-state hashes.
No restore optimization is implemented: every result says `restartMode:continuous`.

Default per-process caps are 180 seconds wall (600 for age), 3072 MiB V8 old space,
and 4096 MiB sampled RSS. Override with `--wall-ms`, `--heap-mib`, `--rss-mib`.
The parent polls process RSS at 1 Hz and records explicit `wall-budget` /
`rss-budget` stops. A V8 old-space OOM is distinguished by retained child stderr
and its exit, not inferred merely from an RSS drop. These are harness capacity
limits, not proof of the machine's natural full-game limit.

## Measurements

* `--profile` on `relic-late` uses V8's main-isolate CPU sampler over the measured
  interval. `window.cpuprofile` retains raw samples. JSON reports include the
  top15 self-time sites and a marshalling share: copy/clone/JSON/structuredClone/
  serialization plus freeze/hash helpers divided by total sampled residence,
  including idle and GC. Native work may charge its JavaScript caller; unknown
  native encoders remain unattributed. This is not a process-CPU partition.
  Run a bare unprofiled comparison for latency, then profile and allocation jobs
  separately. Profiling/sampling change execution cost.

* `process.cpuUsage()` gives process user/system CPU over the timed interval;
  residence and CPU are separate. Phase residence splits commands/advance/observe.
  Jobs retain OS load averages at start/end. Compare back-to-back runs in alternating
  order when other developers share the machine.
* In-process RSS/heap samples run every 100 ms when the engine yields, plus window
  endpoints. **Window peaks are sampled lower bounds**, not exact peaks. Samples
  may be delayed by synchronous work. External RSS samples and the OS process-
  lifetime high-water RSS are retained separately; high-water is not a window peak.
* `perf_hooks` GC entries are drained after the window, with start epochs filtered
  to the timed interval. GC worker CPU and concurrent GC residence are not deduced
  from these durations.
* V8 inspector `HeapProfiler.startSampling` enables **both**
  `includeObjectsCollectedByMajorGC` and `includeObjectsCollectedByMinorGC`.
  Summed weighted `selfSize` therefore estimates cumulative V8 allocation during
  the window, including freed sampled objects, **not retained heap growth**.
  Allocation stacks and sample counts are retained in bounded summaries.
  Default interval: 65536 bytes, overridable with `--allocation-interval`.
  This is statistical, not exact byte accounting; rough error scales like
  `1/sqrt(sampleCount)`, with allocation-size/stack correlations and instrumentation
  bias. Native/profiler/external allocation is not accounted as V8 object bytes.
  Sparse near-zero measurements cannot certify the eventual <64 KiB/s target.
  Sampling creates overhead and can affect GC scheduling; quick reports its
  incremental cost and observation parity separately from counter overhead.
  `--bare` disables both the source loader and allocation sampling in every job.
  Use bare runs as the primary CPU/residence comparison; allocation and counters
  remain explicitly unknown there. Measure allocation/counts in separate jobs.

  The loader also counts `fitPassiveRaysCalls` and `coalesceTracksCalls` at
  function-body entry. These counts describe fits and coalescence invocations,
  not ray visits, candidate pairs or merges. Its declaration matcher accepts
  one nested parameter-expression level (such as a packed-ray default).

## Opt-in counter coverage

`CBEAMS_COST_COUNTERS=1` installs a runtime source loader **only in benchmark
children**. Off means no loader and no added engine branches or calls. It does not
modify engine files. Instrumented wrappers add calls/rest-argument allocations;
their cost is real and is not subtracted from reported results.

Named static call sites cover JSON.stringify/parse, Object.freeze,
structuredClone, crypto.createHash, common clone/deep-freeze/certification helpers,
association gates, history/light-cone queries, report-delivery entry points,
object flight differencing, numerical integration, guidance, fire-evaluation,
contact-ID matching and orbital-intercept calls.
JSON's local combat forwarding wrapper is counted at its caller, not again at
its nativeJSON implementation. Common expression-bodied JSON clone helpers are
counted at their encoding call; block/function helpers at entry. Freeze walkers
count recursive visits, not unique frozen objects. Hash counts mean constructors,
not encoded bytes or digest CPU. Delivery counts mean entry calls, not number
of individual reports. Algorithm counts are named function invocations, not
inferred physical work.

`lightConeQueries` remains the count of named `retardedSample` dispatch/owner
entries, including refusals and delegation; it is not a unique-root count.
`uniqueRootsSolved` counts completed bracketed or segment-quadratic geometric
solutions in `combat-model.js` and `ordinary-history.js`, excluding refused
queries and exact-query reuse. Delegating to an owner is counted only by that
owner's completion site. Multiple physically distinct historical continuity
spans can solve separate roots. Counts cover only these ordinary native kernels;
other sensor-model root functions are not claimed. Inspect the source-site
inventory before comparing older reports, which lack this category.
Here “unique” excludes dispatch/owner double counting, not redundant solves
performed by older per-module owners: those completions still count separately.
`quadraticRootsSolved` is the subset completed by the segment quadratic; its
absence from older sources is unknown, not zero.

The loader masks quoted strings/comments/templates; calls embedded in template
interpolations, aliases, computed methods, indirect callbacks, differently named
helpers and non-top-level modules may be uninstrumented. The JSON includes the
exact recognized source-site inventory. A covered but uncalled category can be
zero; an unavailable category is **null**, as are all counters when off.
Source edits on another branch can change coverage: inspect it before comparing.

Quick's on/off parity compares complete delivered observations for both sides.
Its sequential cold-process overhead ratios are a **smoke measurement**, not a
controlled ABBA statistical claim. Repeat in alternating order on a quiet machine
before drawing small-performance conclusions.

## Scaling and comparisons

Every available metric/counter is fitted to `a*N + b*N²` within each shape.
Negative coefficients and residual RMS remain visible. Endpoint exponents above
the declared degree +0.35 are diagnostic flags, never pass/fail. Integration and
guidance have a linear expectation; sensing/association/history candidate work
may be quadratic in receivers × emitters. Boundary encodings, freezing and hashing
are separately flagged as potential steady-loop work, but whole-window totals do
not prove that work happens at 20 Hz. Allocations/encodings on the steady numerical
path should approach zero; use allocation stacks/call sites before attributing cost.

`--compare A.json B.json` prints B/A rates and peak ratios with explicit
coverage/fixture/log-match indicators. Zero denominators or missing metrics produce
null, never infinity or a fabricated zero. Do not treat different rules, logs,
counter/profiler configurations, coverage or hardware as a clean paired speedup.
