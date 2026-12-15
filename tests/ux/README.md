# Relic Run UX recordings

The Council Round 5 check uses a single headless browser at 1920×1080.
It writes twelve uncropped screenshots and `metrics.json` to
`.test-work/council-r5/`, without an HTML report:

```sh
PLAYWRIGHT=/path/to/playwright node --test --test-concurrency=1 tests/ux-council-scenarios-ui.test.cjs
```

The direct-strike view is part of that pack. The coordinated-strike browser
test separately checks preview, staging and sealing:

```sh
PLAYWRIGHT=/path/to/playwright STRIKE_WORKFLOW_SHOTS=.test-work/council-r2/companion \
  node --test --test-concurrency=1 --test-name-pattern='desktop whole strike' tests/missile-strike-workflow.test.cjs
```

Run from the repository root (no new dependencies):

```sh
PLAYWRIGHT=/path/to/playwright node tests/ux/run.cjs
PLAYWRIGHT=/path/to/playwright node tests/ux/run.cjs --scenario layer-navigation --viewport 1920x1080 --slow 250 --headed
PLAYWRIGHT=/path/to/playwright node --test tests/ux-harness.test.cjs
```

Options: `--scenario name,...`, `--out dir`, `--viewport WIDTHxHEIGHT` (minimum/default `1920x1080`),
`--headed`, `--slow ms` (interaction pause; default 180). Without `PLAYWRIGHT`,
the runner tries `require("playwright")` and skips if unavailable. Output defaults
to `ux-runs/<timestamp>/`. Explicit output directories must not contain a manifest.
Open `index.html` locally for seekable videos and screenshots; `ai-review.md`
provides a text/screenshot review itinerary. Server archives remain in `logs/`;
they are private test artifacts, not suitable for publication.

Each `scenarios/<name>.cjs` exports `{name, task, decision, viewport?, setup(ctx),
steps:[{caption, run, expect?, shot?}]}`. Register its name in `run.cjs`.
`setup` is recorded but not numbered; failures skip subsequent steps, capture a
failure screenshot and retain a short recording tail. Each scenario gets a fresh
browser context and external-opponent match. Only the opponent uses API mutations;
human-side actions use real browser input.

After **every executed step**, the runner records visible alerts, statuses,
prototype banners, invalid fields and commit warnings in `manifest.json`,
`index.html` and `ai-review.md`. Informational statuses are retained separately
from warnings. Validation/forecast errors, save failures, invalid/needs-correction
states and PROTOTYPE notices fail unless that step declares matching
`expect: { warnings: [/PROTOTYPE/] }`. Every warning must match; an unrelated
failure is never excused by an expected prototype. Missing expected warnings also
fail. Expected notices are explicitly marked EXPECTED in the reports. Optional
`expect.check(ctx)` provides additional assertions; legacy `expect(ctx)` checks
remain supported. A failed step retains its notices and bounded own-plan
diagnostics even when an interaction/assertion throws. Skipped steps were not
checked and have no notices. Console/page errors remain independent failures.

`orbit-altitude-drag` and `gateway-transit-continue` require valid, sealable final
drafts. Gateway continuation selects a gateway relative to the preceding
**predicted exit on that layer**, never an original ship pose in another layer.
Orbit guidance is not a global obstacle-avoidance planner. In seed 1573, the
intercalated-layout fixture selects `gate-1-2-2-3` then
`gate-0-1-0-4`; appending an Ember orbit intersects Cinder
(radius 100,000 km) near +11,466 s on leg 3. The error offers an explicit alternate-gateway
button (`gate-0-1-1-3` in this fixture) only after a real forecast achieves the orbit and clears all changed
ships' predicted failures. Search is bounded to three larger-ring candidates,
not proof that no other route exists. Nothing changes until clicked, stale
results cannot authorize changed drafts, Undo restores the prior route, and
Seal remains separate. `orbit-hazard-recovery` deliberately reproduces the
collision with narrowly declared warnings, then requires a completed orbit
forecast and a valid edited final plan after recovery. Its negative steps do not
weaken the ordinary orbit scenario's no-warning requirements.

Helpers: `page`, `api(side, action?, body?)`, `saveJSON(label, value)`, `mapPoint(deliveredObjectIdOrPoint)`,
`move`, `click`, `rightClick`, `drag`, `press`, `waitPhase`, `ready`, `shot(label)`,
`marker(kind)`, `assert`. Pointer helpers accept screen coordinates, selectors or
locators. Mouse/trackpad and keyboard are the supported inputs. `mapPoint` mirrors the UI's
camera transform (including all-layers projection when available) without
mutating its state. Layer mismatches are errors outside all-layers mode.

The injected `#ux-harness-overlay` uses a shadow root, fixed positioning and
`pointer-events:none`. It does not participate in layout or game assertions.
When writing generic DOM assertions, exclude `[data-ux-harness]` and its shadow
content. Assertions should target the game's own IDs/classes, not all elements.
Video offsets use the context's page-creation monotonic clock; recorder startup
can introduce a small frame-level offset. The manifest retains console errors,
page errors, expectations, step timings and screenshot paths, never credentials.

`deployment-assembly` uses real rail-token/module-overlay drags for refund, purchase, new-ship
creation and transfer. `deployment-keyboard` exercises pickup, target cycling,
drop and cancellation before deployment. Both run at the desktop design size, 1920×1080.
The rail stays on the left in player-relative orientation. Both public opposing
90° arrival-radius arcs are shown, never opposing chosen vectors. The assembly
scenario also splits a module into a distinct hull, drags the shared fleet entry
without recombining hulls, explicitly merges the child back, and drags an entry
beyond the old narrow window to verify legal deployment and undo. Split hulls
inherit the source group; explicit Detach creates a separate nearby entry.
`deployment-arc-positions` places three groups independently and checks unchanged
rail layout and group identity. Group, Detach and Reset remain normal controls.
The UI sends `arrivalGroups` and per-ship `arrivalGroup` directly to the engine.
Independent groups deploy across the full ±π/4 arc, without a prototype warning
or compulsory reset. The three-group scenario verifies each own physical entry
and velocity after deployment. Invalid hardware, outbound vectors and overlapping
hull placements still block deployment with corrective feedback.
Browser regressions also drag detached and coincident groups, including their
velocities, without moving another group or the camera. Planet/moon orbit arrows
require a 120px screen radius, fixed 4px size and at least 90px spacing (eight maximum).

Assembly acceptance checks measure the fixed left rail at 1920×1080: token boxes remain unchanged across hover/focus expansion, close,
drag-enter and cancellation. Module expansion is an anchored overlay, never
rail layout. Drops onto expanded tokens work without a second attempt.
Tokens show one coloured module-shaped pip per installed module, a count, and
bounded square-root diameters (30 px at four modules, 60 px at eleven). The ship
name and composition remain accessible text; expansion has no competing prose
tooltip. Hover/focus/click reveals modules; right-click or ContextMenu / Shift+F10 reveals ship actions.
The default camera favours the own arc, about 17% closer than the initial Stage 6
framing. Its 90° span limits further zoom without clipping legal entry points;
the entire own band and nearby outer gateways stay reachable. Home fits the
whole system; F fits the selection. No quadrant
interiors are filled. Tests check unrotated world-bearing serialization for the
same displayed drag on both sides. The harness projection helper mirrors rotation.
The deployment UI test retains measurements/screenshots beside its fixture archive.

Independent entry groups need no prototype notice. The
**Regroup to common entry** icon explicitly shares one entry and velocity across
the fleet and is undoable. Solver review is compact: objective, entry/velocity, approximate
time/Δv, three legs and Accept. Approximate values are geometric proxies, not
guided promises; the information glyph explains Quiet. One-line prototype
notices expose the full reason on focus/hover. Placement protects the target
body, its public orbit track, delivered cross-layer pointer and forecast route,
as well as other active editing controls.

`deployment-arc-positions` moves three independent groups to distinct bearings
across the full arc, keeping hull identities and stable rail tokens. It verifies
enabled Detach controls, valid deployment and each group's physical pose and
velocity. Roster leaders are drawn only for on-canvas entries,
not clamped to an edge when inspecting a distant moon system.
`deployment-solver` selects the L2 courier from the rail while viewing L0,
right-clicks Ember, chooses Quiet, reviews entry/velocity/three goal-gated legs,
accepts, and deploys entry only. Pre-deployment search is explicitly PROTOTYPE:
the preview endpoint accepts commands at current deployed poses, not hypothetical
arrival plans. Public geometric seeds search three supported bearings, three
speeds and public gateway pairs. The straight-segment surface filter is merely
a seed filter, not a guidance safety claim. After deployment, three existing
preview calls reject actual forecast impacts, failures and incomplete orbit goals.
Successful drafts remain unsealed for review. Quiet ranks forecast propulsive Δv
over the stated 18-hour horizon, weighted by sampled public opposing-arc proximity;
it is a burn-work/emission proxy, not a sensor/detection prediction or global optimum.
No hidden enemies, hidden placement, alternate observations or simulation mutations
are used. Replay orientation is UI-only and anchored to the earliest available own
opening pose (exact arrival axes are absent from retained render chunks); truth is
labelled neutral. Expected solver prototype warnings apply only before verification.

`regroup-split-merge` and `regroup-keyboard` deploy two hulls at the same supported
entry with legal 5 km normal-space offsets (0.3125 local km in layer 2), and
coast for a real execution window to establish continuous coupling.
They exercise exact-module transfer, split, physical docking, undo and ordinary
Seal through map clusters, with real mouse drags. The links
use delivered local-fleet readiness, not geometric proximity alone. Detached-hull
drafts coast and cannot be retasked until a later boundary. Whole-cluster drops
stage Dock (merge during execution), never an immediate hidden topology mutation.
Regroup status uses ship names beside the clusters, clear of the phase clock.
Ready-partner range/speed stays attached to that partner's cluster; gesture hints
are tooltip/accessibility descriptions rather than repeated rows. Placement
prefers the rearward side of the selected velocity and tests complete standing
and draft trajectory segments and delivered own trails, including sparse segments
crossing the viewport.
Split targets reserve extra label clearance. Regroup scenario assertions check
clock separation, named status, local readiness and hull-label clearance at 1920×1080.

`meetup-continue-split` selects two hulls, stages a shared fixed meet point, drags
it to replan both approaches, sketches joint burns and a draggable future split,
chooses departing whole hulls, closes/reopens the sketch, then explicitly removes
the prototype before sealing supported approaches. Each ship independently
goal-gates a fixed waypoint (≤1 km to point, ≤0.05 km/s) and holds on arrival.
The corresponding pairwise goal is ≤2 km and ≤0.1 km/s, not docking readiness;
no ship chases a still-moving leader instead of waiting at the point.
Each leg has a timeout. These orders never merge hardware or claim coupling.
Joint departure lacks an all-members arrival gate;
reconfigure dock/transfer/separate execute from the current boundary, not at a
future sequence node. There is no formation/follow command. Consequently all
joint/split sketches remain labelled PROTOTYPE and block sealing; they are never
silently flattened to independent burns. The track is a screen-space schematic,
not a combined-mass prediction. Split membership selects whole existing hulls;
physical module division remains the ordinary post-arrival Regroup flow.
Each ship's path carries one ETA/Δv label; node, joint and split labels use the
same collision avoidance and leaders as other map labels. Assertions check their
bounds against all labels and keep the instrument at least 12 px clear of paths.
Δv is the engine's actual waypoint-guidance integral of thrust/mass over the
**whole forecast**, including holding corrections, not a minimum transfer cost or
net speed change. The panel names that profile and horizon. In particular, large
impulses can reflect sustained guidance corrections after the arrival gate opens;
the UI neither changes guidance nor substitutes an idealized burn estimate.
The PROTOTYPE reason lives in the badge tooltip; its terse commitment warning
and remove icon must not increase the commit cluster's height.

`layer-navigation` also checks the all-layer projection: exactly one split-colour
vector glyph per same-ring/sector site cluster, ≥26 px clearance between glyphs,
and faint leaders back to every exact normal-space anchor. Each retained site's
layer pair has coloured pips; names appear only on hover/focus/selection.
Both active-layer transit destinations remain available in the combined glyph's
context menu. Body-label bounds must clear the glyphs. The three outer boundaries
coincide in normal space and use one ring, not three labelled annotations.
The large boxed “l” in older captures was the recording harness's transient
keystroke echo, not a game instrument. Videos still show input echoes; new stills
clear them before capture so they cannot be mistaken for map data.

`time-scrubber` plans a real arrival/orbit, checks its exact transition-epoch
body ghost, drags the view-only rail, advances
to that epoch, resets with End/NOW, and steps with bracket keys. It then explicitly
tasks an own escort and an opposing courier to the same explicit public waypoint,
then advances up to sixteen bounded windows until own sensors deliver ranged contacts.
No contacts are injected, and no hidden target pose enters the orders. It
records one later boundary and scrubs back to that earlier
delivered observation. Recorded Fit frames its earlier own track and the nearest
public landmark instead of magnifying a single hull in empty space. Tracks join
only snapshots received before the cursor; later-retained navigation cannot
back-fill an earlier view. Assertions compare drafts, selection, planning time and seals before
and after every scrub and require zero POST requests. They check received epochs,
absence of future ghosts, and clearance from the commitment instrument and scale.
The pure `time-projection.test.cjs` tests include an old exposure received only at
a later boundary, recursive moon ephemerides against engine `bodyPose`, exact
leg-arrival ghosts, growing contact uncertainty and discontinuous path segments.
This is a local open-page recording, not archive reconstruction: reload starts a
new recording, and intermediate historical times hold the preceding known
boundary. Public ephemerides still move at the requested cursor epoch.
The player API has no observation-history endpoint. Its current observation has
only the latest private `turnReport`, a decimated rolling own trail (roughly
180 seconds), and the last 64 raw beacon rays per channel. Those are not prior
boundary snapshots, contact versions, inventory, scores or derived intelligence;
raw reception epochs also do not reconstruct later processing/delivery.
Safe, complete reload back-fill therefore remains a server/API gap, not permission
to use operator archives or filter today's derived knowledge by exposure epoch.
The readout tooltip explicitly says **page session; reload clears history**.
Turn-upper-bound and forecast-end tick glyphs replace the clipped prose legend;
their explanation is available on readout focus/hover and in the range tooltip.
All contacts and cargo extrapolations are explicitly conditional CV assumptions.
L1 orbital tracks are labelled L0 projections, never physical deep-layer bodies.

Meet-up labels now name `ΣΔv` and the full forecast duration on each approach,
not only in the panel tooltip. A seed-1573, two-hull stationary check at legal
offsets ±5000 normal-space km (312.5 local km to their midpoint in L2) produced
3736.56 and 3398.37 km/s cumulative impulse over 21600 seconds. Net velocity
changes were only 0.071 and 4.683 km/s; one goal timed out and the other opened at
17790 seconds. These are actual integrals of thrust/mass × seconds, in km/s,
below their 3840/3456 km/s full-thrust ceilings. Long-running guidance corrections
explain the apparently implausible values, not a UI scaling or summation bug.
No simulation/guidance behavior was changed.

### Arrival forecast impulse audit (seed 1573)

Both `deployment-solver` and `time-scrubber` save `*-arrival-analysis.json`
with the geometric seed and the canonical preview path, transitions, and
total Δv. The interval breakdown below is from the earlier seed-1573 audit.

The Quiet geometric seed is **≈241 km/s, ≈6.4 h**, not a guidance result.
The selected engine forecast reaches Ember at **18,514.866 s (5.143 h)** but its
ΣΔv **3,798.184 km/s covers 64,800 s (18 h)**:

| Interval | Duration (s) | Propulsive Δv (km/s) |
| --- | ---: | ---: |
| Leg 1, L2 → L1 | 1,694.600 | 176.000 |
| Leg 2, L1 → L0 | 1,948.450 | 237.404 |
| Leg 3, acquire Ember orbit | 14,871.816 | 1,638.244 |
| After the final goal, retained orbit guidance | 46,285.134 | 1,746.536 |

Arrival-only impulse is **2,051.648 km/s**. Consecutive powered-step headings
change by more than 90° **81** times during orbit acquisition and **5,098**
times after the goal (10,530 post-goal steps). Post-goal vector-summed thrust
impulse is only **0.917 km/s**, versus 1,746.536 cumulative; strong evidence of
guidance chatter/work, not a physically necessary minimum transfer cost.
Circular speeds around Cinder are about 149 km/s at 900,000 km and 125 km/s at
Ember's 1,280,621 km radius. Ember's local 80 km-altitude circular speed is about
2.27 km/s with a 4,128 s period. These checks do not prove the seed's 241 km/s is
achievable, but do not justify presenting the full-horizon impulse as necessary.

The sampled L0 approach sweeps about **132° absolute / −97° net** around Cinder,
not a full pre-arrival revolution. Another **258°** is drawn **after** arrival
while following Ember during the remaining forecast; this explains most of the
apparent ring. The UI now explicitly labels **Seed ≈Δv** before deployment and
**Forecast ΣΔv / 18 h** afterward, separately from the +5.1 h arrival time.

Deployment markers now use one centroid-centered ship glyph per group, with one
selection square and an open-diamond velocity handle. Physical per-hull lateral
offsets still deploy unchanged, but are not drawn as competing group entry
markers. Rail leaders terminate at the exact group entry, including under the
player-relative rotation. The shared polygon is also used for deployed ships.
The entry hit target is 32 px; its outline is
invisible. `tactical-ui.test.cjs` checks area centroids, velocity origins and
directions over multiple player rotations. `deployment-arc-positions` checks
actual painted geometry and emits three nearest-neighbour **2× marker crops**
alongside its full-view screenshot. These crops are included in the manifest and
HTML review. The white ring in earlier captures was the harness cursor, not an
additional map selection ring; the scenario now moves it away before inspection.
