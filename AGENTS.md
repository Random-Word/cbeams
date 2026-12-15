# cbeams project instructions

## Engineering principles (learned the hard way)

Two engine rewrites failed because cloning, encoding, hashing, certification and
object handoffs dominated fast numerical kernels. Do not rebuild that machinery.

- **Admission test:** retain a runtime safeguard only for a named plausible
  player-visible harm. No demonstrated gameplay harm means remove it, regardless
  of cost. Do not add a new runtime safeguard without naming the concrete
  player-visible harm it prevents; a test catching an ownership bug is fixed by
  fixing ownership, not by restoring always-on certification.
- **One owner per field:** use owned fixed-layout records and scoped read views.
  Validate external input once and changed physical eligibility at use. Copy at
  actual mutable escape boundaries, not at each internal handoff. Do not clone,
  hash, recursively freeze or certify internal publications defensively.
- **Strike plans:** a v21 private application owns intent, arrival review and
  unconsumed posture latches, never guidance or fuse clocks. Seal through
  ordinary orders, check one-shots at the SYSTEM exchange and use the receiving
  hull's delivered evidence for every local gate. Hold is not abort.
  Slot inspection distinguishes a temporary takeover, verified resume of the saved
  route and clocks, supersession, and unproven lineage. A resume does not restore
  a cancelled posture latch or attribute unversioned arming/detonation receipts.
- **Price interfaces for speed:** name owner, revision/lifetime, frequency, changed
  rows/bytes and allocations. Per numerical tick: zero heap allocations, encodings
  or cross-language calls. At the 0.5 s SYSTEM exchange use numeric deltas/views;
  compile order/topology changes once. Materialize observation objects only at
  interrupts, officer wakes or turn stops. A converted slice owns producers and
  consumers; do not insert numerical islands into the old object pipeline.
- **Integrate before fan-out:** deliver a runnable 28-hull increment first.
  Measure whole games and fleet-size/match-age scaling with the cost harness;
  microkernels and tiny fixtures establish neither throughput nor memory headroom.
  Apply v20 bubbles and safeguard removal before choosing further optimization.
- **Ordinary engagement views:** SYSTEM reads scoped native frames while paused.
  Native engagement clocks are absolute (`absolute-v1`); the native runner owns
  contact records and physical module clocks through the tactical window.
  Half-second settlement borrows these records; only observations, officer wakes
  and accepted boundaries materialize detached pictures. Cue indexes preserve
  first-qualified order and refresh on native picture changes; numerical track
  propagation writes caller-owned scratch without escaping it.
  v20 projects contact state once per bubble; hull ownership views are
  lazy. Mutable side-index entries own their records, never the cached clock view.
  Retained/public frames materialize the ordinary contact array. Receiver-local
  forecast and covariance caches last one immutable invocation/epoch; finite-light
  broad phases only cull candidates, with exact swept-circle gates unchanged.
  A commander observation owns one detached bubble contact map shared by its
  member-hull views; it never borrows the world or a previous observation.
  Fleet captain snapshots detach mutable contact/friendly geometry but share
  immutable receiver-local receipt records and lists. Freeze admitted records
  in storage, without shadow copies. Route list edits through the versioned
  helper, including same-length replacements and capped eviction plus append.
  Survey estimator containers remain mutable and private; freeze their stored
  evidence records, replace updated records/arrays, and publish shallow immutable
  containers sharing those originals. Keep bound-root estimator aliases within
  their original receiver scope; split mutable containers at bubble separation.
  Withhold processed-original bookkeeping. Development checks assert frozen
  publications; keep them off during timing.
  Weak publication caches follow source lifetimes, not match age.
  Captain reviews borrow own state only within their paused invocation. Before
  a real decision escapes, detach mutable hardware/orders; share immutable
  evidence and static public gateway geometry. Private response/wake ledgers move
  between review roots, not into packets; copy only for a real rollback or dispatch.
  Captain validation worlds share the packet's frozen evidence records (and their
  survey memos) inside fresh private containers; copy anything not frozen.
  They settle in a detached private bubble table (`Bubbles.detach`), never the
  world's, and share the hull's received picture read-only behind a fresh top-level
  intel object; validation must never write received contacts or `seen` ledgers.
  Stored bubble contacts are owned frozen records replaced on update: writers call
  `writableContact` (installs a private copy) then `storeContact`; merges thaw only
  their own copies. `Fleet.snapshot` publishes one frozen contact list per picture,
  shared by every bubble member and captain packet; consumers spread a record
  before any receiver-local edit. Settlement projections are memoized per picture
  and its contacts container, so validation pictures sharing that container read
  the captain's projections. Live natives and unfrozen (freshly decoded) contacts
  are copied per snapshot; `friendly`, retired/alias maps and review subsets stay
  per receiver.
  Live replay hooks observe the single loaded engine through a process-wide
  registry; never load a second engine instance for sampling. The engine exposes
  `__replayRead` only while that registry is installed.
  Bubble merges may skip an aliased container repeated immediately (or the target's
  own), which is an exact no-op; never skip distinct containers with equal content.
  Planning copies omit the engagement config's moduleHistories: only a live
  tactical runner reads them. Ordinary-history `maxRadius` is a read-only memo
  invalidated by every row write and retention change.
  Last-known contact summaries share frozen records through versioned list views.
  Captain traces use copy-on-write roots/rows, so later same-review
  notes cannot rewrite the observation's trace. Structural copies replace
  captain JSON round trips; complete request hashing occurs at decision dispatch.
  Per-hull review-signature caches compare detached small projections and retain
  only the latest value/digest per facet; changed hardware, cargo or alerts invalidate them.
  Ordinary v20 pictures retire merged records and hypotheses unsupported for
  more than 180 seconds, the association horizon. Explicit flight/system targets
  remain until retasked. Keep at most 64 scalar last-known summaries per bubble,
  with an omitted count; never project these as current contacts. Do not merge
  independent current returns merely because truth positions are close.
  Reuse immutable source/hull views across native revisions; automatic pointing
  reads only its freshest eligible ranged hypothesis, not a full unused hull view.
  Bubble fire geometry/distinct-scan indexes belong to one exact evaluation epoch.
  Owned passive ray sets share admitted measurements and invalidate fits by changed
  set/expiration, not repeated field certification. History owners interpolate
  shared hull columns directly; module spans own historical membership/emissions.
  Strategic arrays index continuity spans by retained endpoints and length;
  aligned module histories reuse the hull's selected emission row.
  Linear light cones use segment quadratics with bracketed fallback, never a
  cached root for a changed receiver pose/epoch; Kalman scratch
  never escapes into a returned posterior.
  Strategic sensing shares one light-cone solve per receiver pose/epoch and
  hull only when the module and hull share the complete retained kinematic grid.
  Transferred modules and differing continuity limits or prefixes use their
  original module trajectories, preserving the finite-light bisection result.
  Passive CV trials solve incoming light time with a stable quadratic; unsupported
  trial speeds retain iterative evaluation. Evidence ordering reads ingress-registered
  numeric identities; deduplication preserves distinct source/receipt pairs.
  The 20 Hz guidance handoff borrows controller, prior, payload orders and physical
  module records read-only; route progress and intercept caches remain policy-owned.
  Address/fresh-track indexes invalidate with native picture revisions. Shared-picture
  coalescence skips only identical confirmation histories after a no-merge pass;
  merges still require the next real member pass to normalize separation evidence.
  Public ephemerides reuse exact epochs in a bounded runner-local cache. Tactical
  SYSTEM survey reads paused native trajectory roots, retaining its own capture
  emissions, beacon/operation clocks and history. Eligibility indexes live membership,
  not pointing spans. Body/cargo beacons and passive operations use R82's3σ
  single-link pooling, noisy spread and Gaussian1σ spectrum. Surveys cache delivered-ray
  body geometry and update exact baseline from new/expired evidence. Receiver
  survey input retains the last 1800 seconds of measurement epochs, without
  reopening delivery deduplication or discarding last-known fixes. Fit reuse
  requires identical ordered live inputs; published rays retain local provenance. Public
  interposers rule out impossible body hypotheses; unresolved plausible partners
  block premature dwell qualification. Mobile scalar fixes retain a debiased isotropic
  formation footprint separately from centroid uncertainty. Active coded pooling
  and ordinary transient-flash readouts remain unchanged.
  Reach wakes require a displacement-speed bound for custom integrators; SYSTEM
  includes public gravity and emergency thrust before its endpoint speed clamp.
  An unknown custom integrator without that bound stays awake.
- **Developer switches:** `dev-flags.cjs` exports the shared mutable
  `devFlags:{checks,proof,replay,metrics,experiment}`, all off for runs;
  `game-server.cjs` accepts `--dev-checks|proof|replay|metrics|experiment` and
  library hosts pass `devFlags`. Gate producers, imports, timers and collection.
- **Saves:** one owner atomically publishes a complete accepted SYSTEM/native
  boundary checkpoint plus commands/receipts and provider results; retain the
  previous save. Check file integrity at write/restore. Do not require cold
  reconstruction, record chains, full-state proofs or a restore on every save.
  Store each history once: version-2 runner checkpoints and the save view omit
  the engagement's entry `moduleHistories` copies. Players observe a new boundary
  once its snapshot (native export plus head-frame encode) is taken; node frames,
  gzip and fsync run in the background behind a save fence (see below).
- **Replay:** display retained accepted render frames with perspective/gap labels;
  reconstruction and determinism verification never gate display or resume.
- **Artifacts:** never delete or rewrite existing archives. Their formats, key
  order, random samples and reader APIs do not constrain new code. Record a build
  identifier and reject unsupported save schemas at restore.
- **Experiments:** budgets, AARs and attestations are opt-in tooling.
  Commanders follow the shared play process; strategy/fit records apply to ordinary
  AI deployment too, without changing human commands or simulation rules.

## Integrated Relic Run defaults

New and resumed live games use only `rulesVersion:21`: same-side, same-layer hulls form contact
bubbles with 150,000 local km join / 180,000 km split hysteresis in every layer,
unlimited chains and one shared contact picture per bubble; sensor physics stays at each sensor.
Captains receive their bubble picture plus own hull, hull-relative fire/arming
checks remain per hull, and inter-bubble delivery follows processing then light delay.
The residual jam cap is 120; concealment supports seven-band manual tasks or
automatic allocation for self or a same-layer ally. Retained render frames remain viewable for older rules.
SYSTEM bearing/delay noise is Gaussian at the reported σ.
Track positionSigma scales with the estimate's range, not true range.
Beacon spectrumSigma uses the SNR-implied range for its class, not true range.
Measured power, SNR and band readouts share one Gaussian 1 dB flux error per return; derived σ uses it.
Passive pictures resolve emitters beyond 3σ only; smears are formation
contacts ("1+"), and flashes stay apart. After confirmed hypotheses claim their
tracks, unclaimed tracks from two distinct receivers can fix range when each is
the other's sole admissible partner and the inflated covariance passes the
geometry gate (`spec.html#passive-resolution`).
`resolution-limited-v8` seeds from the best delivered baseline-to-range source pair
plus an orthogonal pair; use other baselines only for uncovered tracks. Linear
bearing/rate statistics rank fallback trials, never reject a full light-time fit.
Established hypotheses assimilate new rays through a catalogue-noise CV EKF.
Run the full association/exclusive-assignment search every2 seconds on the absolute
integration grid per picture owner; the ray-fit window remains8 seconds.
Only genuinely new nodes and source/layer/merger changes trigger immediate searches.
Unlocalized, alternative, expansion and spectral evidence waits for the scheduled search.
If revalidation leaves a previously localized receiver/layer picture empty, run
one recovery search on the next batch with new rays, within0.5 seconds. Partial
membership losses wait for the grid while that layer retains a localized picture.
Allow at most one extra search per owner per2-second grid cycle.
A failed recursive gate freezes that group's updates until revalidation; publish its
propagated prior with ordinary CV/catalogue covariance, labelled `suspect:true`,
without freshening measurement clocks. Keep pending rays for the full search.
Retain ordered evidence, held-prior prefixes and private owner/estimator/recovery state through
saves; never relay the local estimator or average away formation extent.
Allied hull kinematics are exact and instantaneous across layers, without
navigation delay or uncertainty growth; allied module health is not shared.
In per-kind module spectral bands (`spectral-law.js`), cold emission is
ε=.05 per live module, and unresolved returns pool summed bands before association.
Deceivers conceal/project at most7 bands; r_f(N)=r_f(1)·√N. Jamming raises passive
and active noise floors, with residual jam capped at120× thermal (`jamCeiling`); its own band stays
unmasked. Leakage is unattributed noise, never band evidence. Evidence reads
present|weak|not-detected, never absent/concealed.
`fusePolicy:"strike-armed-v1"` keeps warheads inert outside strike. Default
`arm:"terminal"` latches on a fresh delivered ranged estimate within `armRange`
(100 km default, 12–2000), measured from that hull; a bubble estimate qualifies
for every member. `immediate` arms 0.5 s after strike starts. Ends/replacements
disarm; regrouping never inherits arming. Arming events are owner-only.
Active echo ∝ G_tx·σ/(R_tx²·R_rx²), R_a=150 km: wide sweeps reach ÷√8 of a
cued beam. Jam falls as 1/R_j², giving active burn-through; sensorPower/10·G_tx
is passively visible beyond ranging reach. Jam uses n·jamPower·G(w_j) inside
its transmit arc (0 outside), ×G_rx in the receive window, ×1 in its sidelobe.
Home-on-jam pools every unresolved source's jam as signal; resolved jammers stay
J_other (`otherJam`, SNR tightens σ to `homeOnJamCap`), yielding bearing/type,
never range. Echo σ =0.18 per live module, separate from beam-capture cross-section.
See `spec.html#rules-v21` for the current rules.

New games use125 points (25–300, step5), public starting sites and exact-budget
deployment. Every module has mass1 (hull0); drives supply1.1 force through
`driveRatedForce`. Ordinary armed/cargo hulls target0.64–0.68 km/s²; light craft
may be faster. Per-leg emergency power is1.5× rated force with per-drive heat/burnout.
Macro geometry is half v16: outer4,000,000 km, arrival3,600,000 normal-alignment km,
halved gateways and planet/moon orbital radii. New games record
`gravityPolicy/bodyOrbitPolicy:"hierarchical-kepler-v1"`: Cinder μ=2,500,000,
unchanged planetary μ, and moon μ floored for four capture-shell Hill radii.
Periods obey `2π√(orbitRadius³/parent.mu)`; raw summed point-mass gravity has no
frame correction. Generation bounds all-phase frame residual to10% of local
orbit/capture gravity and requires Hill radius≥3shell radii. Body radii, local
capture limits and sensor physics stay unchanged; pinned archives keep their source.
Excavation is3600 s plus300 s coupling. Speeds remain240 arrival /600 maximum.
Armed Pathfinders is the125-point editable default. Fixed doctrines appear only at
their75/125/200/300-point budgets; other allowances get a labelled fitted proposal.
Loading remains editable and never installs missions. Arrival groups stay available.
Extractions decide first, then destroyed opposing hardware purchase points;
warheads count0. Use one casualty ledger across ordinary and public profiles.
Public starting sites reveal neither current occupancy nor mobile cargo.
The targets of a direct two-relic win near20 turns and cautious play near50 remain
unvalidated design goals, not turn limits or permission to change physics.

## Product and visual direction

cbeams is a 2D modular space-tactics game about imperfect information, fleet
composition and simultaneous orders. Human and machine controllers must use the
same private observations and commands. UI convenience must not reveal hidden
truth or change simulation rules.

The interface is an in-universe holographic tactical instrument in a CIC, not a
web dashboard decorated as science fiction. The visual reference is early
science-fiction vector/holographic CG, including the original Ghost in the Shell
film: dark negative space, fine luminous geometry, a bright holographic palette
(saturated cyan, allied electric blue, enemy red/magenta, muted blue planets and moons, amber stars/gateways,
violet intelligence, green confirmation), subtle glow and ghosted
trajectories. Keep the playable geometry honestly 2D. Do not add fake altitude,
parallax, decorative cockpit frames, scanlines, glitch effects or excessive bloom.

## Attention is the primary design constraint

Before adding an element, name the current player task and the decision that
element supports. If it supports neither, remove it from that view. Reevaluate
existing controls at every phase transition.

Classify information before choosing its presentation:

- **Must see:** current phase/time, selection, objectives and relevant progress,
  actionable threats, invalid/stale orders, consequential warnings, commitment
  state and the next primary action. Never put these only in tooltips or hide
  them with the panel that caused the warning.
- **Needed for this task:** selected ship's flight controls when plotting;
  acquisition conditions when capturing; a module's mission/duty settings when
  tasking that module; budgets/purchases when assembling; timeline when replaying.
  Reveal these based on phase, selection and explicit subtask.
- **Reference/debug:** definitions, explanatory prose, exact inventory IDs,
  numerical alternatives, raw JSON, source-build metadata and archived logs.
  Use labelled disclosures, tooltips, help/glossary or developer views.
  Promote failures (including failed saves) out of reference views immediately.

Conditional disclosure must be predictable, not clever at the player's expense.
Keep action locations stable; do not move or remove a focused control during an
edit. Preserve open-task state through rerenders. Leave a discoverable, labelled
way to reopen hidden controls. Never silently choose a mission or issue an order
because the player selected or focused an object.

Apply three tests to every element, including spacers, text, frames, icons,
buttons and information displays:

1. If we delete it, does playing the game get worse? If not, delete it.
2. Can we identify when it helps a decision? If so, show it in that context
   rather than permanently.
3. Can it live closer to the object or action it serves? Minimize both pointer
   travel and the distance the player's attention must jump.

The game is desktop-only: mouse/trackpad and keyboard, with a minimum supported
viewport of 1920×1080. Smaller viewports and mobile devices are unsupported.
Keyboard equivalents and accessible names remain required.

## Interaction locality and game affordances

Keep the object, its relevant information, its actions and their feedback
spatially connected. Selecting a ship should reveal a compact contextual command
cluster near that ship; queuing a burn should lead directly into its on-map
vector, with the preview and confirmation nearby. Do not make the player select
a hull, cross the screen to an unrelated sidebar, then return to the hull.
A control that opens a panel should open it near that control or its subject,
not in the opposite corner.

Use modern game affordances where they improve the actual task, not as a
checklist of permanently visible widgets:

- Hover/focus reveals concise evidence, explanations and relevant secondary
  options. Selection reveals durable object information and available actions.
  Provide keyboard equivalents; essential actions cannot be hover-only.
  Hover must never issue orders, change selection or expose hidden information.
- Use on-select and context menus for object-specific commands. Their anchor
  and placement should be predictable, avoid obscuring the object/trajectory,
  and remain stable while the player interacts. Do not make controls chase a
  moving ship or vanish as the pointer moves from the ship into its menu.
- Support band-box selection, additive/subtractive selection and group commands
  where multiple vessels are relevant. Distinguish selecting from camera panning
  and dragging a ship/vector. Show which vessels a group command will affect;
  locked or ineligible vessels must not silently receive different orders.
- Provide discoverable hotkeys and user-assignable keyboard shortcuts. Show
  current bindings in tooltips/help; detect binding conflicts, persist changes
  locally and provide reset-to-defaults. Respect text entry and modal focus.
- Make display overlays individually toggleable, with keyboard shortcuts and
  visible/discoverable state. Reveal task-specific overlays when useful, such
  as trajectories while plotting, sensor coverage while tasking sensors, and
  uncertainty while inspecting contacts. Distinguish automatic contextual
  visibility from the player's explicit overlay choices and preserve those
  choices. Overlays must use only delivered evidence and permitted replay data.

Locality is not an excuse to cover the workspace with floating menus. Show the
smallest relevant action set, expand only for the active subtask, and keep global
actions such as settings and turn commitment in stable, appropriate locations.
These are design requirements, not a claim that every affordance is implemented.

## Spend pixels deliberately

- No persistent top bar, game title or scenario chooser in the playing view.
  Use a small corner menu icon and help icon on the background. Scenario/setup
  choices open a modal from that menu; they consume no space when not in use.
- Do not add a button merely to manage another UI container. Mandatory assembly
  stays open until deployment and needs no Fleet toggle. During play, selecting
  a ship reveals that ship's controls; clearing selection removes them. Do not
  leave a fleet roster or an empty inspector permanently on the map.
- Assembly is not command planning. Do not show navigation, sensor, deception
  or weapon missions while purchasing/regrouping modules. The tactical UI has
  an explicit Deploy fleet step before recon tasking; Relic Run's deployment
  already provides this boundary.
- The map is the primary workspace. Do not reserve full-height columns for
  short lists or inspectors. Prefer bounded, content-sized edge instruments that
  float over the map with enough contrast to read against trajectories.
- Boxes are functional, not default decoration: use them for inputs, selection,
  drop targets, warnings or genuine grouping. Prefer alignment, proximity,
  typography and a restrained separator to nested cards and repeated borders.
- Remove empty panel tails, oversized headings, redundant labels and padding
  before reducing readable text. Do not fill useful map negative space merely
  because it is empty.
- Use the smallest clear glyph, not the largest available button. Separate
  visible glyph size from hit-target size. Aim for 16-18 px desktop glyphs in
  28-32 px targets. Never trade keyboard access for a dense screenshot.
- Prefer one row of related actions or module choices to several rows. Repack
  automatically; allow deliberate wrapping/scrolling for large inventories.
  Show a common value once rather than repeating it in the roster, inspector,
  toolbar and status banner.
- Icons should be evocative and distinguishable by shape, with consistent
  bright holographic colours. Keep names, quantities, velocities, angles, units and
  important state as text when that is clearer. Never encode meaning by colour
  alone. All icon controls need accessible names and focus/hover explanations.
- Fleet assembly is spatial: module bubbles form ships; dragging transfers,
  splits or merges them and clusters repack. Purchases, refunds, costs and undo
  remain legible. Do not replace dragging with a destination-name dropdown and
  Move/Cancel form. Keyboard users pick up with Space and drop with Enter on
  spatial ship/new-ship/refund targets; Escape cancels. Undo, cancel, remove,
  and similar secondary actions are small labelled icons, not text-button rows.
- Details should appear only when useful: uninstalled-system controls, purchase
  controls after deployment, future replay events and inactive targeting forms
  do not belong in the default view.
- No explanatory subtitles. Do not put help sentences, captions, taglines or
  "this does X" prose under headings, fields, sections or controls. A control
  gets a short label (or an icon with an accessible name) and its value; the
  explanation goes in a hover/focus tooltip, a small keyboard-focusable `?`
  glyph, or the help/spec pages. Visible prose is reserved for must-see state:
  validation errors beside the field, warnings, and consequential outcomes.
  When reviewing a view, count visible sentences; each one must justify why it
  cannot be a tooltip or help entry.
- Unavailable controls stay in their usual place, visibly disabled (dimmed),
  so players can find them later. Hovering or focusing one shows a brief, clear
  reason; when several reasons apply, list each. The reason lives in the
  tooltip, not as visible prose beside the control. Use `aria-disabled` with an
  accessible description so keyboard and screen-reader users get the same
  explanation.

## Map and command interaction

- Map hover and module, arc and plot previews coalesce pointer updates by frame
  and use the release coordinates to commit. Tutorial pings reposition on layout invalidation, not
  while idle. Captain briefing text stages without a trajectory forecast; browser
  recovery batches these edits and flushes before undoing, sealing or leaving the page.

- Vectors are geometry on the map, not an always-present "approach vector" or
  "vessel details" form. Drag handles; annotate velocity, course and units
  beside the vector and explain with tooltips. Optional precision inputs open
  from the selected vector annotation or its keyboard shortcut, never as a
  default assembly disclosure. Ship details belong to the selected ship only.
- Intelligence belongs on the map when it is spatial: bearings, contact
  uncertainty, evidence age and relic fixes. Do not require an Intelligence
  panel to discover it. Historical logs and raw observations may remain in an
  on-demand menu dialog. Never substitute hidden truth for delivered evidence.
- Fast wheel/trackpad zoom anchors the pointer. Provide focus, fit,
  keyboard navigation and follow that preserves zoom. Fit/focus must account
  for floating panels; "on canvas" is not enough if a ship is covered by UI.
- Selection is not targeting or commitment. Target picking must be explicit.
  Escape/pointer cancellation must not leave a half-issued gesture.
- Load real standing/draft orders, not misleading form defaults. Distinguish
  standing (solid), draft (dashed/triangle) and sealed (lock) states with more
  than colour. Preview asynchronously without allowing old replies to overwrite
  newer edits. Invalid/pending drafts cannot seal.
- Unchanged ships retain orders. System-only edits must not restart a burn or
  capture dwell. Requested turn duration is an upper bound; report actual elapsed
  time and interruptions, not a promised jump. Reject requests below60 simulated
  seconds with structured duration diagnostics.
- Planning is paused. For multi-burn plots, separate the start node, acceleration
  vector and duration span; do not overload arrow length with both power and time.
  Show acceleration, duration and propulsive delta-v beside the edit, with optional
  numerical precision and keyboard alternatives. Closing an editor keeps
  its draft; Escape cancels an active gesture exactly.
- Distinguish scheduled intervals from goal-gated legs. "Achieve this orbit, then
  burn" must wait for the orbital condition, with an explicit timeout that stops
  later legs on failure. Group members have their own hardware and goal clocks.
  Preview horizon is separate from turn duration. Predictions must identify
  constant-velocity contact and uncontested-capture assumptions.
  Forecasts assume the targeted relic is present; never branch on relic presence.
- Interrupt for newly delivered decision-relevant evidence, not hidden enemy
  actions. No nonterminal stop may end an execution window before60 simulated
  seconds, including combat or severe hardware losses. Coalesce early notices
  with their original epochs; only a terminal game end or match stop may end earlier.
  Explain requested/agreed/actual rollout durations and make terminal
  reasons visible to both players. Prefer exact own-carrier navigation over a
  noisy beacon estimate; distinguish forecast formation geometry from coverage.
- Machine-command failures need structured ship/leg/field diagnostics, actual
  limits or residuals where available, and a concrete recovery action. Distinguish
  invalid hardware/schema, a hard physical limit and a failed guidance forecast;
  absence of a successful forecast is not proof that every trajectory is impossible.
- Show only delivered evidence and its uncertainty/age. Replay is chronological:
  no future outcome, event or trajectory leakage before playback/explicit skip.
  Clearly label post-match truth and alternate perspectives.

## Design review and acceptance

Use real gameplay screenshots, not promotional art with the HUD disabled.
Useful comparisons are DEFCON's sparse map overlays, Homeworld's edge command
strip and NEBULOUS's compact fleet rows/selected-ship controls. Borrow principles,
not game assets or decorative copies. Publisher galleries:

- https://store.steampowered.com/app/1520/DEFCON/
- https://store.steampowered.com/app/244160/Homeworld_Remastered_Collection/
- https://store.steampowered.com/app/887570/NEBULOUS_Fleet_Command/

For each interface pass:

1. Inspect actual screenshots for assembly, planning/engagement and replay at
   1920×1080. Name the dominant decision in each.
2. Measure occupied interface area, default panel heights, toolbar rows,
   overflow and target sizes. Compare against the prior view. A larger canvas
   behind an opaque overlay is not reclaimed usable space. Trace common actions
   from selection through editing to confirmation; inspect pointer/attention
   travel and eliminate unnecessary cross-screen round trips.
3. Verify important map targets are not hidden by floating controls. Exercise
   actual pointer, keyboard, disclosure and commit flows, not only DOM
   presence. Include no selection, missing hardware, invalid/pending drafts,
   save failures, tactical interrupts and the largest supported fleets.
4. Keep existing behavior and controller contracts intact. Update directly
   related help/specification and tests. Do not call it finished based only on a
   plausible stylesheet or passing non-visual tests.

## Ownership, saves and commands

Each implementation subagent uses its own branch/worktree outside the primary
checkout. Integrate in a separate integration worktree; update the primary only
when main updates. Preserve uncommitted work. Commit/push only with authorization.
Prefer replacing poor designs to compatibility layers. Test intended physics,
statistics and causal behavior, not incidental JSON order or old random samples.

One match owner/queue serializes mutations. Serve cached accepted private views
while one owned working runner resolves; publish by revision/pointer swap.
A failed transition must not publish half a turn. Save the complete SYSTEM world
and paused native runner at each accepted boundary: RNG, pending photons/reports,
motion/source history, resources/clocks, topology, guidance, bubble/contact state
and pending provider invocations/results. Retain latest + previous, not a second
proof/cache path. Stage private files, pair state in one revision and atomically
replace the manifest. Promise saved only after durability; otherwise expose
accepted versus saved. Restore supported version/length/checksum once, not by replay.
After a crash rerun only the interrupted window from that boundary using retained
commands and provider results. A world-only JSON or render frame is not a save.
Boundary saves (manifest schema 9, format version 4: gzip of length-prefixed v8
frames, head then packed native-node slices) are taken while
`resolving` is still true, because player reads touch caches. Observations then
show the new boundary with `saved:false`; the durable write overlaps planning. The
save fence holds every seal/validation/forecast and the next resolution until the
previous boundary is durable; replay acceptance, history and officer close follow
durability. A failed background save restores the last durable boundary
(`resolutionPending` → operator-paused `TRANSITION_FAILED` with `cause`), records an
operator failure and never starts another resolution. Operator-only
`server.saveStatus(id)` reports `state` (`saving|durable|restoring|failed`),
accepted versus durable revisions and the last failure.

At ingress check authentication, own-side/module authority, finite schemas and
boundary revision. Apply physical eligibility where the action occurs. Keep one
durable `(side,boundary,requestId,payloadIdentity,outcome)` command receipt; a small
command digest or exact comparison suffices. Persist one exact pending mutation
before send and reconcile its own receipt after uncertain delivery. Do not invent
a new payload or blindly retry a mutation. Bind validation to draft + boundary
revisions and require explicit unchanged submission. Keep validation/errors and
receipt facts outside conversation summaries. A save/encoding failure preserves
the last good state and reports bounded actual field/size/error diagnostics.
Reuse clearance only for an in-process seal at the accepted boundary while its
own forecast inputs remain stable. Restored commands and direct applications
keep authoritative validation and reassessment by default.
Bound real external work and storage; pause/fail before overflow, never overwrite
live history, truncate valid evidence or kill a match to meet a benchmark.

## Delivered intelligence and player controllers

Use v20's bubble picture, integer `(origin hull index,sequence)` observation IDs
and a small old→new contact remap. Ambiguous remaps visibly invalidate targets.
Keep observation, processing-ready, reception and delivery epochs distinct;
forwarding, extrapolation and bubble merges neither freshen evidence nor add
independent support. Retain measurements needed for tracking, inspection and actual
delivered history, not a lifetime raw-original conflict/proof ledger.
Keep physical history needed for photons, occlusion and hits under its owner.
Missing causal coverage is an error/need for history, never evidence of no signal.
Evaluate same-epoch decisions from one pre-decision cohort view, then apply results
against boundary/order revisions and changed hardware. Persist each bounded
provider result under a stable invocation ID before apply; consume it once on rerun.
Current manifests pin reflex delegation and watch-absent routing at seal and are
durable before any provider journal entry. Receipts record actual inbox acknowledgment.
Older save schemas are refused before loading state, with their found and
supported versions. A refusal releases ownership. Historical replay is unaffected.
Deterministic builtin outcomes regenerate.
Native watches with no installed responses inspect scalar receiver views before wake admission;
inert cores omit unused packet hashes. Routine watch-absent passes do not append
repeated no-op log rows. Keep half-second material reactions, routing transitions,
and decisions, and detach actual officer packets. Reuse contact projections only
within the same frame.

`play-state.js` supplies the common human/AI decision projection; `play-commands.js`
supplies finite typed schemas. Commanders receive their bubble union; captains
receive their bubble picture, own hull, directive and bounded authority.
`order-tool-registry.cjs` builds closed model actions and decodes them into those
commands. Publish stable definitions for each phase and authority scope; validate
current IDs and eligibility at ingress. Use default captain presets from the
core, and open the program editor to tune presets or author watches.
Neither receives hidden world/opponent truth, another captain's memory or ambient
tools. Scope tools and credentials at ingress, including origin/localhost checks.
Keep fleetDirective distinct from attributed captain amendments. Amendments cannot
expand authority; physical separation keeps the existing module IDs/resources.
Dispatch per hull; one same-epoch decision cannot see another's uncommitted result.
Alerts bring own failures/worsening severity to attention, coalesce and re-arm;
proximity uses delivered age/uncertainty/relative motion. Alerts grant no authority
and force no evasion. Core captains react to first material own failures in-turn;
the60-second commander floor does not delay captain reactions under standing authority.
Installed watch programs, eligible escalation and configured
providers are different facts; configuration alone does not invoke an officer.

Named inspections use stable subjects/facets, not arbitrary snapshot paths.
Prioritize failures/officer attention/cargo/review, count omissions and retain
direct inspection for omitted exceptional hulls. Spatial bins count hypotheses,
not hidden enemies. Partial surveys are not probabilities or empty-site proof.
Keep raw rays/forecasts behind requested lossless pages. Bound each encoded
external message once, including errors/previews: ResultStore payloads are4096
UTF-8 bytes normally,16384 for selected tools,4096 for pages; envelopes add overhead.
Report remaining calls and reserve the last captain call for explicit completion,
including after rejected reads. Never auto-submit or bypass authority on exhaustion.
Keep retained commander repair handles inline, even when full diagnostics page
out. The reserved completion call can confirm a repair without a page read.
Reuse a pending repair's handle through incomplete confirmations at the same
snapshot and draft revision.
Use the shared capability table for captain authoring and authorization; publish
executable recovery calls and inspection recipes only through the active tool
registry.
Stateless providers need actual model windows/reserves, not character guesses;
native SDK/ACP sessions use native compaction, not host rolling admission counters.
No token-metadata prerequisite, manual restart or extra READY turn gates tools.

Use persistent player controllers, one private credential/home/conversation each.
Commanders use `game`, captains `ship`. Reconnect only on real failure to the same
session with the same persona/model; missing session load blocks, not replaces.
SDK sessions use isolated storage/cwd, scoped callbacks and denied native
file/shell/web permissions; role prose alone is not isolation. Keep connections
warm, cancel/drain/disconnect on close and release ownership after in-flight calls.
Captain persistence requires stable match/side scope plus hull ID and separate
receiver sessions. Ordinary controllers have no gameplay deadline. Bound individual
provider operations/calls; transient transport errors back off to60 s, permanent
auth/configuration/storage/authority/conflicting-receipt errors block visibly.
Missing usage is harmless. Never erase pending orders or renew an experiment
deadline on reconnect. Keep own pages available across reconnect.

Optional `planningClock:{initialSeconds,incrementSeconds}` is a per-side Fischer
wall-clock bank (`spec.html#planning-clock`): human games default untimed (`null`),
`experimentMatchOptions` defaults to 1200+90. In fixed planning, grant the increment
at the first decision and 600 s sync boundaries, not at mid-window wakes. The bank
runs only while an attended side's planning decision is unsealed; deployment,
resolution, holds and downtime are free. At 0 the server seals continue-standing-orders for every hull, discards drafts,
and is not a loss. Observations show only the own clock, including net change from
the initial bank and the last closed decision's spend; both histories are post-match.
Commander invocations end at own bank + 30 s grace (untimed: 30-minute watchdog),
with no default tool-call cap. Captains and workshops retain their configured caps.
Keep experiment gameplay deadlines in host timers, out of player prompts and tool responses.
State the bank neutrally; `SEAL_DEADLINE` fires only on a low own bank.
Supervisor `planningDecisionMs` is a stall guard after a running
bank + 10 minutes.

Compare current/previous published own views only; duplicate/unseen polls do not
rotate baselines. Expired/foreign history IDs report errors, not “unchanged”.
Captain comparisons require receiver scope; absent baseline reports unavailable.
Do not let comparison/save failures modify orders or leak another receiver.
Use the shared `playerBrief`. Prescribe a play process: plan extraction/denial,
engagement tactics, tactic-derived loadouts, fleet awareness and every hull's purpose;
brief captains on intent, SA, ROE and withdrawal before the first planning seal.
Review changes, plan drift, idle fleets, reserves, coverage and captain orders each
turn, then revise or deliberately retain and seal. Require deployment strategy/fit
facets, not particular strategies, tactics, fleets, presets or model invocations.
Staff assistance is optional. Player review and ordinary sealing apply to voice/text.
Audit errors from the recipient's knowledge and authority; provide feasible recovery.
The compact combat guide reads public `ModulePhysics.EMISSIONS`; transient light
is noisy evidence, not an authenticated firing/casualty receipt.

`game.report_game_defect` records bounded operator-only own evidence and stops both
sides unfinished, not conceded/defeated. The opponent gets only `opponent_stopped`.
Authenticate before `MATCH_STOPPED`; keep own receipts/history available. Accepted
execution may drain. Never send the reporter's private text to the opponent.

### Voice and TTS authoring

Write for the ear. Keep compact UI copy in `line` and put natural spoken English
in `spokenText`. Use one or two short sentences for a captain transmission. Spell
out terms and units (`HP`, `EW`, `ROE`, `SA`, `km/s`, `km`), and use names instead
of raw IDs such as `a-training-2-6` or `shield-on-fire`. Avoid slashes (`fire/contact`),
middots (`·`), pipes (`|`), ampersands (`&`), arrows (`->`), `T+` timestamps,
measurement symbols (`±`, `°`, `Δv`), parentheticals, and Markdown.
Say “two of three” for a ratio and “at least five” for a threshold.

Log each relevant captain transmission with a replay button. During turn playback,
release reports at their recorded epochs, speak at most one lead per ship in a short
window, and overlap at most two ships without queuing. Browser speech has one channel.
Log untimed or skipped reports without speaking them during playback. When jumping
straight to NOW with autoplay off, at seal, or in one Adjutant reply, speak at most
one captain lead. Within a match, stopping turn playback leaves manual replays and
briefings alone; switching matches or sides clears all active and queued speech. Run
`node tools/generate-adjutant-audio.cjs --check` to audit authored clips without
generating audio.

## Replay and shared implementation

Use shared `tactical-ui.js` / `tactical-ui.css` behavior through `system.js` and
`game.js`. Browser JS stays dependency-free; Node uses CJS. Relic Run links to
`/replays.html?id=<uuid>`. Persist live render chunks with shared projection/cadence,
private A/B evidence at its epoch and labelled post-match truth. Read-only sampling
belongs in physics; bounded deferred transport and a worker own encoding/gzip/fsync.
Publish a small accepted-boundary revision manifest, never candidate/future frames.
Active live replay remains operator-only. Capture failure preserves physics and
retained prefixes; show gaps/unfinished status. Live-captured frames are the normal
display path. Restart imports a digest-checked accepted prefix and resumes sampling
at the restored boundary; only an uncaptured interval before that boundary is a gap.
Rollback discards candidate frames and reattaches a fresh sampler after restore.
The legacy writer's false whole-session restart gap may be corrected in the display
projection only when retained complete-prefix indexes and chunk digests establish
an exact resumed boundary; original indexes and chunks remain unchanged.
Boundary-save schema6 and later games write no planning checkpoints and have no physics
reconstruction path. Optional developer reconstruction (`--dev-replay`) exists only
for older schema3–5 archives: sequential from the initial state, or parallel
segments where such an archive retained planning checkpoints. Neither reconstruction
nor full-state verification gates display or saved-run continuation. Same-origin/localhost replay access needs
no operator token for stopped archives. Interpolate compatible positions only,
never cargo/hardware/evidence or discontinuities. Invalidate incompatible caches.

## Developer tooling (opt-in)

Use `node --test tests/*.test.cjs` or the focused related suite. Mutation-isolation,
clock/dedup, receipt fault-injection and fresh-process crash-resume tests catch
gameplay regressions. Do not restore always-on certification to make them pass.
`tests/computation-perf-coverage.test.cjs` runs current-rules gameplay workloads
with deterministic call budgets and V8 function coverage. New named navigation,
sensing and combat functions need an executed workload; exclusions are limited
to non-computation helpers and must be removed once exercised.
Use `PLAYWRIGHT` for an existing browser package, `GAME_UI_FULL=1` for full coverage;
SDK tests need `npm ci`; video scenarios need `node "$PLAYWRIGHT/cli.js" install ffmpeg`.
Use `node game-server.cjs` on localhost for actual play and retain local logs.

For scripted tactical-pattern play, the host may provision a private
`patternReadCapability` in each commander's player credential. Keep workshop
write capabilities out of those credentials. Out-of-match author hosts get the
closed tools from `server.patternAuthorTools({capability, editId?})`; omit
`editId` to create with `expectedRevision:0`, or bind an existing own pattern
before exposing the tool. `node --test tests/pattern-tools.test.cjs` runs a
seeded SYSTEM skirmish with scripted providers and retained private replay.
For a real-model experiment, `node skirmish-run.cjs run --pattern-workshop
--dir .test-work/RUN --model-a gpt-6.2-sol --model-b claude-sonnet-5.5
--play-minutes 60 --debrief-minutes 1` authors each private library in an SDK
workshop before creating the match. The gameplay sessions get read-only
capabilities and their own authoring note. Optional captain wakes use separate
receiver SDK sessions; pattern children remain deterministic.

The developer flag contract above gates assertions (`checks`), state comparisons
(`proof`), offline reconstruction/verification (`replay`), profiling (`metrics`) and
experiments (`experiment`) at their producers. No ordinary-run certification,
counter updates, profiling workers/timers or benchmark enforcement. The removed
research engines live only in Git history and `spec.html#engine-rewrites`; do not
reintroduce them as selectable runtimes.
`node replay-verify.cjs --log-dir DIR --match UUID` is an explicit expensive
developer command, never an automatic display, save or resume step.

With metrics enabled, use the cost harness on28/40-hull early/aged quiet, combat,
mixed, regroup/ablation and capture workloads. Follow chronological600 s spans with
normal interruptions and whole-game runs; short tiers steer investigation only.
Use five paired unprofiled repetitions, profiles separately. Age each build from
recorded commands; use same-build scratch checkpoints and compare uninterrupted
aging, restore, cold and warm runs. Sweep fixed task forces, dispersed singletons,
churn and age at fixed N. Count queries/interval scans/association candidates,
copied exchange bytes, materializations, encodings and allocation with declared
coverage. Test instrumentation-off parity/overhead; missing counters stay unknown.
Separate simulation, storage, providers and waiting; residence is not CPU.
Report RSS separately from heap/thread memory, retained bytes from logical writes,
volume free space from game bytes, HTTP bytes from unknown provider wire traffic.
Never serialize just to count bytes, duplicate worlds for metrics or reduce cadence.
Retirement must name the lost decision value and demonstrate unchanged or improved
targeting/reassociation, not merely a better performance score. Benchmarks are development tools.

## AI experiments (opt-in)

Select an experiment explicitly before enabling budgets,
campaign notebooks, reflection tools/prompts or completion attestations.
Experiment requirements do not gate ordinary deployment, play or resume.
Use persistent controllers and `system-experiment-run.cjs` for match-local failure
isolation. Give finite gameplay/debrief budgets (normally60+5 wall minutes), or
explicit completion-based offline debrief; never renew deadlines silently.

Autonomous experiments may extend useful runs, start informative full-scale games,
repair infrastructure and stop waste. Record finite renewals and reasons. Default
gameplay games to Sol 6.2 vs Sonnet 5.5. Earlier measurement games r1–r5 used
Sol 6.1; label the model change when comparing results. Luna-only games are for
infrastructure smoke tests, not gameplay evidence. Use Opus/Astra only to test an
intelligence hypothesis.
Label coaching/constraints, choose meaningful seeds/fleets and preserve comparisons.
Prefer a fresh game to substantial migration; preserve unfinished archives.
Report material outcomes/failures promptly; seek product decisions or help with
irreplaceable-data risk, not routine budget/test/repair choices within these orders.

Before asynchronous launch, the main developer session owns a lightweight watcher
and normally five-minute status backstop. Record run/artifact/deadline/owner/handles;
verify notification with a bounded synthetic completion. Read durable phase/progress,
not just process/HTTP liveness. Planning activity and actual execution progress have
separate stall anchors reset at phase changes. An old accepted boundary alone must
not cancel advancing execution; heartbeat alone is not progress. Keep cheap lifecycle
signals for an enabled supervisor without profiling/native receipt archives.
On termination/failure/stall report last accepted turn/time/reason and debrief/replay
status before diagnosis finishes. Coalesce alerts and re-arm for closeout outcomes.
Watchers do not supervise mutations, restart players or extend budgets. Stop them
after delivery and complete or explicitly blocked closeout. An asleep machine or
closed CLI needs an external notification path, not an in-session promise.

In the selected experiment, resume the SAME retained player context for offline AAR;
no fresh agent, telemetry-authored reflection, new observation or opponent/world input.
Use `system-player-run.cjs` / prepare-submit-status helpers and read effective
`debriefStatus`, not an agent's prose. Missing contexts remain pending; isolate the
failed match. Collect both private reflections after both stop, then audit retained
chronological replay where available; label capture gaps and unsupported reconstruction.
Do not call experiment closeout a completed game. Experiment continuation preserves
sessions, pending mutations, prior closeouts and explicit renewed authorization;
ordinary resume requires no reflection or attested continuation.
Keep questions in closing prompts, not live mission text. Attribute learned advice
to source games, distinguish observed facts from interpretations, include confidence,
applicability/counterexamples and unresolved hypotheses. Never teach fixed bugs as
rules or count repeated closeouts as independent games. Share lessons only after
play stops; strategy advice remains optional, not an order.

## Relic Run invariants

Three objectives occupy distinct planet-and-moon families; two extractions win.
Public geometry is independent of hidden placement, not a promise of equal routes.
New qualified delivered fixes interrupt after earlier candidates without epoch-only
repeats, subject to the60-second nonterminal window floor. Each operational capture
module holds one cargo; `moduleId` and physical
inventory determine ownership, never cached `carrierId`. Cargo flags/counts derive
from that inventory. Extra modules add capacity/redundancy, never excavation rate.
Private body evidence and mobile cargo tracks stay separate; do not associate using
hidden carrier IDs or placement indices. Capture names public bodyId or delivered
cargoId. Pickup/invalidation at one site cannot reset another's work/commitment.
Scoring clears cargo, not the ship; scores and extracted relics never respawn.
Opposing eligible active extractors stop unfinished excavation only for overlapping
attendance at that site; departure resumes unit rate. Tied coupling has no tiebreak.
Report only delivered local interference, not opposing identity/position/progress.
Relic beacons originate at genuine relics; capture activity originates at tasked
capture hardware. Hull spectral deception cannot forge relic radiation or pickup.

Arrival groups independently enter layer2 within their public ±π/4 arc at local240
km/s, editable0–600, moving inward/tangentially. Reject empty groups/overlap. Gateways
have no docking-speed limit and preserve local velocity. Fold-boundary excursions
are neither defeat nor proof of unreachability. Flyby/intercept forecasts distinguish
search scope, target uncertainty and cadence/energy opportunity from fire eligibility;
they never silently impose velocity matching or promise a shot.
At planning every surviving own hull remains editable and explicitly addressed by
new orders, continue or hold. Hold/continue preserve standing clocks. Fixed-planning
requests600 s, with60 s only from delivered brief-flyby eligibility;1–6 windows need
both sides' consent and stop on significant changes. Each continuation window has
its own60-second floor. Early severe-loss tiers and other notices coalesce until
that floor with original epochs and worsening-tier summaries; there is no severe-loss
bypass. Captains keep reacting in-turn. Never auto-reseal in a loop.
Persist both inputs before asynchronous resolution; private turnReports never expose
opposing receipts. Failures retain the boundary and unseal only the triggering input.

Physical module IDs, damage, resources, missions, clocks and emission histories
survive regrouping. Hull grouping creates no mass, energy, HP, signature, aperture
or cadence. Destroyed hp≤0 hardware ablates: keep its identity/history and cargo
drop, exclude mass/allocated structure/cross-section/cold signature from physics.
No automatic jettison, debris bodies or debris integrator. Apply at damage epoch
without velocity kicks; conserve surviving mass/momentum. All-dead hulls have no
thrust/cross-section. Payload structure follows its surviving hardware; simultaneous
fused warheads retain captured fuse identities, not ablated parts.
The ordinary module lane owns one packed hull trajectory, shared by hull readers
and module emission/state spans. State-only pointing publications do not add an
unchanged pose at an already covered earlier epoch. Historical trajectory
membership, ablation and both gateway limits remain explicit. Friendly sources
and ineligible layers are filtered before solving; dead hardware cannot emit new
light, but its earlier photons remain eligible. Incoming/outgoing geometry is
shared only within the exact receiver pose/epoch, with module-specific duty and
aperture applied afterwards. Internal module rays use flat numerical scratch;
unresolved bands still sum before private association.
Pool unresolved physical emissions before association; distant sensing reveals
neither true grouping counts nor IDs. Keep shared `module-physics.js` primitives
and `module-topology.js` ownership. `command.reconfigure` stays ordered, transactional
and simultaneous-seal applied. Test coincident versus resolved emissions.
Missions, shield charge/cooldown, laser clocks and `actuationGroup` follow module
IDs. Merging does not cohere independent laser arrays or borrow shield facing/banks.
Lasers have no stored charge/capacity/recharge/admission resource: preserve pulse
energy (laserPower·pulseDuration), propagation, damage and per-module nextFire.
Shields retain capacity, recharge and cooldown.

Runtime/previews share finite-light swept-circle fire control from public surfaces,
delivered hull estimates and exact friendly navigation, never hidden opposing poses.
Unknown objects can physically intercept a pulse without becoming fire-control truth.
Occlusion advances no fire clock, aim sequence or expected damage. Prefer clear
higher-priority targets, otherwise an eligible non-allied delivered
interposer, including explicit target orders. Private engaged-interposer feedback
names intended/engaged local IDs. Duplicate hypotheses are not interposers.
Authenticated friendly hulls and public bodies block; target-occluded feedback names only public
bodies/local IDs/friendly navigation and a clear-sight recovery. Capture tasks use
actual group pose; moduleMissions retask hardware without changing receiver flight.
Finite pulses track module encounters, including newly joined hardware.

Every delivered non-allied contact is a valid target; closing motion never determines
target validity, and inferred intent never gates or ranks targeting. Decoys and deceiver projections may waste
shots. Target priority, delivered ranging/freshness/uncertainty, reach, arc,
cadence, schedules and physical safety govern firing. New games default to weapons
free. `systems.laser.enabled:false` holds all ship lasers and their firing emissions;
`moduleMissions[id].enabled` tasks individual lasers. Hold fire preserves flight,
target priority and clocks; it does not silence engines, sensors or other systems.

Preserve real event epochs and both limits at continuity transitions. Numerical
near-coincidence is not epoch identity. Split ablation intervals at the representable
damage time. Signal windows read accepted physical geometry, not duplicated emission
kinematics. Keep superseded cache windows collectible while held readers remain
usable; avoid closures retaining the prior cache's scope. Fix same-epoch producer
errors instead of inventing segments. Bounded operator error context stays private.
