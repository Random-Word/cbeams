# Tactical patterns: phase 1 DTOs

This contract is for workshop UI (1b) and detach preview/install (2). Phase 1a
does not install anything in a match. See `ARCHITECTURE.md` for the eventual
station, recall, command link, and replay behavior.

## Portable definition: `cbeams.pattern/1`

`pattern-schema.js` exports `PatternSchema` in the browser and the same API via
`require`. `parse(raw)` checks the exact UTF-8 byte limit **before** JSON parse;
`validate(bundle)` checks a decoded object and returns it without editing it.
`jsonSchema` is the closed Draft 2020-12 structural schema. `programSchema`
exports the reachable policy definitions separately. Both are derived from the
same definitions as the validator; the schema alone cannot certify references,
expanded size, hardware, ownership, or other cross-field constraints. Phase 6
can register these shapes plus the host checks in the closed registry. No tools
are registered on the existing model surface.

```text
Bundle    {format:"cbeams.pattern/1", title, root, roles:Role[], nodes:Node[]}
Role      {key, label, kit:[{kind,count}], program:ProgramRecipe, authoring?:{intent,allowedWrites,structured?}}
Node      {key, label?, leadRole, members:Member[], formations:Formation[],
           defaultFormation, choose:VariantRule[], recall:RecallPolicy,
           coordinator?:CoordinatorRow[]}
Member    {key, label?, part:{kind:"role",role}|{kind:"node",node}, required, link:{verbs}}
Formation {key,label,frame,slots:[{member,forwardKm,lateralKm}],zone,approach}
Frame     {kind:"leadVelocity"} | {kind:"bodyNormal",bodyInput}
          | {kind:"contactBearing",contactInput} | {kind:"map",angleRad}
Zone      {kind:"disc",radiusKm} | {kind:"box",halfForwardKm,halfLateralKm}
Approach  {timeoutSeconds,positionToleranceKm,velocityToleranceKmS}
VariantRule {when:{kind:"lowOrbit",bodyInput,enterAltitudeKm,exitAltitudeKm},
             formation,dwellSeconds}
RecallPolicy {beforeLeadFlight:"recall"|"independent",timeoutSeconds}
```

Keys are lower ASCII slugs starting with a letter, length 1–32. Titles and
labels are nonblank, at most 60 Unicode code points. Links use `set-posture`,
`cue`, `clear-cue`, `resume-slot`, and `recall`. Only purchasable SYSTEM module
kinds are kits. `quantum-endpoint` is a possible band observation, not a kit
item or an authored concealment/projection band. Coordinates are local km and
angles are radians (`[-π,π]`). Component bounds are ±100,000 km. Approach and
recall timeouts are 5–86,400 s; position tolerance is 1–10,000 km and velocity
tolerance .01–600 km/s. Variant dwell is 5–600 s.

Each selected member counts as one child hull; a selected node member also
adds its descendants. Admission uses the maximum over each definition's
formations, including nondefault variants, and multiplies repeated references
by their uses. Root depth is one, with maximum depth three counting every
child hull edge (direct role or nested node). Caps: 16 nodes,
32 roles, 8 formations/node, 16 members/node, 16 expanded children, 1–64 live
modules/role. No cycles, dangling references, unreachable definitions, duplicate
assignments or coincident slots. A member must have a slot in at least one
formation; `required` applies only when its formation selects it. An outward
policy cannot use a zero offset. Low-orbit inputs must be declared by a
`bodyNormal` frame on that node; a name cannot mean both body and contact.
Bindings and variant overrides in phase 2 are scoped by member path, not by
definition key. They are not written into the portable file.

## Policy rows

```text
ProgramRecipe {
  systems?:Write[], rows?:PolicyRow[], doctrines?:NamedDoctrine[], doctrine?:Key,
  responses?:Key[], reviewSeconds?:number, doctrineDwellSeconds?:number
}
NamedDoctrine {key, rows:Key[], fuel?:integer}
PolicyRow {key, when:Condition, subject:Subject, writes:Write[], overrides?:Key[]}
Subject {kind:"self"} | {kind:"hardware",system} | {kind:"role",role}
```

`{}` is a valid program. `systems` uses static writes only: no flight, outward
heading, or cue aim. Default review is 15 s (.5–600 s in .05 s increments);
default named-doctrine dwell is 30 s (5–600 s). `doctrine` names the initial
installed doctrine. `responses` references prepared event rows, not executable
source. There are at most 16 authored rows/role.

| Condition `kind` | Required parameters and meaning |
|---|---|
| `default` | None; baseline row |
| `assignedBoundaryCue` | `enterMarginKm,exitMarginKm,maxAgeSeconds,maxSigmaKm,trigger` |
| `assignedBandCue` | Same as boundary cue plus `band,minConfidence` |
| `lostHardware` | `moduleKind`; no remaining operational module of this fitted kind |
| `damage` | `minHpLoss`; native prepared response |
| `flightFailed`, `incomingBeams` | None; native prepared responses |

Cue rows require the receiver's own fresh ranged estimate within the authored
sigma, a delivered current assignment and finite boundary evidence.
`trigger:"within"` admits entry at the entry margin or one qualified previous
sample within that margin and current distance below the larger exit margin.
`trigger:"crossing"` requires two distinct qualified measurement epochs of the
same hypothesis, outside to inside across zero. A band confidence and its
original epoch must qualify independently. No bearing-only, inferred intent,
or guaranteed payload predicate. A row is not a request for a provider wake.

Each write has a `system` discriminator and any compatible fields below.
Omitted fields are left alone except for the effective writes listed below.
Aim is one of `{kind:"fixed",angleRad}`,
`{kind:"outward"}`, `{kind:"cue"}`, `{kind:"auto"}`, or `{kind:"off"}` where
supported; `cue` requires an assigned cue condition. The schema provides the
exact per-system alternatives and numeric ranges.

| `system` | Fields |
|---|---|
| `sensor` | `aim,width,active,policy,focusWidth,schedule` |
| `laser` | `aim,width,enabled,maxEvidenceAge,schedule` |
| `deceiver` | `aim,width,effect,concealBands,projectBands,schedule` |
| `shield` | `aim,width,enabled,strategy,schedule` (`steady` or `cycle`) |
| `flight` | `template:{kind:"coast"}` or `{kind:"burn",headingRad,power,seconds}` |

`Schedule` is `{period,duty,phase}`. Shield `cycle` and its schedule are one
authored setting. `conceal` can use the engine's default spectrum or name
both lists, with 1–3 distinct bands combined. No raw target IDs, paths, or
program text in a write. `aim` owns native mode, pointing operands, and any
native laser priority-list reset; it does not change `enabled`. A sensor
`width` also owns the native clamp on an inherited `focusWidth`. A deception
`effect` writes both band settings (omitted lists reset to `null`), and
`conceal` also writes `deceiver.signalTargetId:"self"`. Dynamic aim gates its
whole write on the cue or frame heading. The native hull patch applies those
same fields to existing task groups, so installation must not bind it over
ungranted hardware. Doctrine restoration tracks effective mission changes,
including laser priority resets and sensor focus clamps, even when the native
patch did not name the derived field. The clamp uses each mission's own
inherited focus, rather than setting a fixed focus.

Named doctrine rows execute in the order of the doctrine's `rows` list. A row
claiming a field already claimed in that list must name its earlier writer in
`overrides`. Independent, nonmatching rows make no change. Separate native
responses cannot compete for a field with one another or a local doctrine.
Static `systems` are the base, not another runtime writer.

```text
CoordinatorRow {
  key, when:{kind:"boundary",...cueLimits}|{kind:"bandBoundary",...cueLimits,band,minConfidence},
  contact:"commanderPriority", zone:"thisFormation",
  members:{kind:"explicit",keys}|{kind:"nearest",keys,count},
  dispatch:{verb:"set-posture",doctrine}|{verb:"cue"|"clear-cue"|"resume-slot"|"recall"},
  dwellSeconds,cueLifetimeSeconds,overrides?:Key[]
}
```

`cueLimits` are the same fields as `assignedBoundaryCue`. The list order
resolves explicit overrides on each recipient stream (`cue/clear-cue` and
`resume-slot/recall` share streams). Every named member must declare the verb;
`set-posture` names a doctrine installed on every named role. There are at most
8 rows/node. No executable message string or runtime send authority is granted
by saving a row.

## Lowered output

`pattern-compile.cjs` exports `lower(bundle)`:

```text
{format:"cbeams.pattern.lowered/1",rulesVersion:20,title,root,requiredCapabilities,
 roles:[{key,label,kit,systems,program,requiredCapabilities}],
 nodes:[{key,leadRole,members,formations,defaultFormation,choose,recall,
         requiredCapabilities,
         dispatch:[{format:"cbeams.pattern.dispatch/1",...CoordinatorRow}]}]}
```

`systems` is an ordinary base systems patch. `program` is an ordinary captain
program (`mode:"hold"` with no watch, explicit authority derived from its
writers, review/dwell, `responses`, and, if authored, named `doctrines` plus
initial `doctrine`). Its generated `(s) => patch` functions are the only
executable text. Source is a function of validated records and literal encoding;
no user prose, external calls, topology, or cross-hull writes. The compiler
checks the existing bounds on source (8,000 characters), count (8), and per-call
and per-hull/second fuel. It runs each complete named doctrine at its declared
budget against the six review fixtures and additional reachable combinations
of authored hardware-loss predicates and qualified within/crossing cues.
`runFixture(bundle,roleKey,name)` returns
`{fixture,doctrines:[{programId,fuel,budget,patch}],responses:[{id,patch}]}`.
The six fixtures are `no-cue`, `bearing-only`, `noisy-range`,
`suspected-payload`, `expired-cue`, `loss`. They run local doctrine through
`validateDoctrines`; response entries are exact patches offered for those
synthetic own-event/hardware conditions, with native pruning of unavailable
writes. The `loss` fixture is a first damage transition: it takes down the
drive if fitted, and the sensor if fitted (otherwise the first fitted kind).
The native projection can offer a prepared burn on first drive loss; that
does not predict thrust or guarantee that the burn can execute. This is not a
rollout or a bound on the cost of all future receiver pictures.

Native and lowered doctrines use the same mission projector and ownership
stacks as temporary captain system responses. Each layered field has a
standing value (including null) and ordered temporary values, with response
layers above doctrine layers. Expiry removes only the retiring layer. A
permanent edit replaces the standing value and drops the layers on fields
it writes, including target-list resets and spectral clears. Sensor focus is
constrained only after projecting width and focus from their surviving layers;
the clamp is never stored as an order. Admission checks standing settings as
well as effective settings. A temporary flight layer owns its purpose, start,
limit, return plan and progress. Covered withdrawals still expire at their
own limits. Fresh flight admission validates command schema and surface
safety. Restore, top-layer retirement and material hardware changes check
physical feasibility and safety from the remaining legs and saved progress;
an unsafe exposure installs a recovery hold with diagnostics. Only a response's
return forecast additionally requires regained capture geometry. A no-return
cover withdrawal keeps its departure as the standing
order; its phase layer remains until received fire clears, so sustained fire
does not restart the burn. Temporary mission layers own cue deadlines and
retire if their required capability is lost. A flight-only response can own
an explicit quiet-period recovery even without a settings override. Cue expiry,
hardware loss and regrouping repair invalid references in the standing order
and in buried layers without discarding unrelated fields or owners.
Officer clocks and return summaries read the stack. Derived capture bindings
follow the effective flight and leg, eligible live extractors, explicit pins
and cancellations. An unpinned flight can rebind a spare: the site's excavation
stays, but the spare's coupling starts at its own local handoff epoch. A matching
pickup completes the hull leg under its own revision, including when a standing
extractor task made the pickup. Execution and forecasts settle the same capture
step, including explicit tasks during non-capture legs and the coast after a
standalone pickup. Commander previews and captain safety checks settle detached
records using own module occupancy and delivered site and cargo evidence; they do
not borrow hidden objectives or site progress. Forecasts share the same receiver
evidence projection: a v20 hull uses its own bubble's survey and qualified cargo
fixes, including their settlement verdicts. Forecasts create one hypothetical
relic per ordered site or delivered cargo origin, labelled `assumes:"relic-present"`.
An empty search is an execution outcome, not a second forecast. Clearance
covers standing flights and retained capture missions; only impacts on hulls
changed by the command reject admission, with the leg and impact epoch.
A flight group continues only if
its ordered hull selection, effective lead and flight are unchanged and every
selected hull's standing instance is live. Naming the same implicit lead
does not restart it. A continuing group validates from saved progress without
revalidating completed legs, restarting clocks or counting as a flight edit.
The continuation decision uses the submitted group before shield stagger or
per-hull module patches expand. A module ID in a group patch addresses only
its selected owner; an ID outside that selection is invalid. The forecast
comparison reads the installed clock rather than assuming a repeated flight
starts over. Formation forecast summaries identify the instance by ID, start
epoch and ordered slot membership, so an omitted hull's standing instance
cannot replace a draft's summary.
Commander and captain forecasts use the installed guidance solution and
progress for a continuing flight, not a fresh solve against updated contacts.
Live guidance stays separate from the receiver packet; detached planning
copies retain the packet's delivered evidence and cargo slots. A paused
response layer retains the solution, not an uninterrupted fuse sample or
range window.
A group change replans all selected hulls together. Reissuing a
terminal flight starts a new instance; a completed capture can bind a spare
after a drop when the receiver has a usable fix. Terminal search guidance,
failed guidance and completed rendezvous, arrivals and translations do not
silently continue. A maintained station remains live. A modeled
detonation ends the hull's exposure independently of how the flight was
submitted. Each hull's clearance runs through the later of the submission
rollout (including its default) and its own remaining sequence end, with
residual coast included. An unrelated hull's longer sequence cannot extend it.
Display and internal phase-local geometry keep their requested endpoints.
Autonomous routes separately retain whole-route admission checks, which may
reject a later goal failure or impact outside the rollout window.
The shared capture step checks the live task, slot and commitment after
docking and before work settles. An ordered loose relic starts at the
receiver's delivered fix and propagates under public gravity. Unrelated
reports do not add objects or change acquisition geometry. Matching cargo
orders share one object per delivered origin; pickup removes it from the
loose set for all receivers. Already-occupied own slots keep their origin.
Captain packets retain each own occupied slot's known pickup origin for private
planning and validation, including withdrawal and payload evasion. Live
geometry and hardware are supplied separately; they do not replace packet evidence.
Slot occupancy, carrier loss, drop recovery and scoring use the simulated
physical records. Browser and officer views state the presence assumption.

The developer-only `tools/capture-diff.cjs --seeds 2000 --primary PATH` oracle
loads `PATH/system-model.js` read-only and compares full admission verdicts and
rejection codes. It varies edit sets and display horizons, retains mobile
evidence through join, split and docking, and checks repeats and omissions
across translation, pickup, drop and sequence progress. It generates live and
terminal repeats for every flight mode, including finite coast and escape
legs, maintained stations, and already-crossed translations. Intentional parity
exceptions are listed in `tools/capture-diff-allow.json`.

Detached bubbles preserve the live
membership and half-second join/split cadence without borrowing the live
picture. Surface impacts
report swept contact time, not the end of the simulation step.
Completion prevents spare assignment. The accepted
survey commitment follows the flight even when the original evidence ages out;
an accepted reissue refreshes a matching explicit extractor's verdict, even when
the new flight pins that extractor, without restarting its task or inheriting
another extractor's coupling. Manifest schema 8/payload version 4 saves store
completion and cancellation as separate facts. Restore rejects older schemas
before loading state; retained replay remains readable. Ending or timing out a flight
stops its excavation without cancelling explicit module missions or erasing
recorded cargo outcomes.
Temporary capture-module assignments are rejected; use an authorized capture
flight or standing module orders.

The opt-in capture oracle runs with `node tools/capture-diff.cjs --seeds 2000`.
Use `--main PATH` to override the default sibling `capture-diff-main` worktree,
which must be clean, detached at `43b868663` and read-only. The engines run in
separate processes and compare capture outcomes after each step; the exact
exceptions and their reasons are in `tools/capture-diff-allow.json`. The oracle
also requires captain and preview trajectories, pickup epochs and leg credit,
leg transitions, timeouts and impacts to agree with execution under the same
static evidence and occupancy, without exceptions. The oracle also checks that
forecasts leave every input unchanged, and detached bubbles preserve live
membership and legal durations at the same epoch. Run
`node --test tests/capture-allocation-probe.cjs` to check rule projection,
inventory filtering and public qualification records at warmed capture steps.
Branch save/restore runs, including checkpoints at pickup and after cancellation,
are compared with uninterrupted runs of that same engine.
Task fields and synchronization bindings follow physical module IDs through
regrouping. A transferred shield without its assigned task group falls back to
steady, not to an unrelated group with the same name. When an existing group is
temporarily hidden by a layer, the effective shield falls back to steady without
rewriting its buried binding. Off-layer or temporarily unresolved targets retain
their orders and resolve only at use.
Detached hulls inherit standing
defaults; independent actuation groups stay independent. Retiring an
issuing hull removes its layers wherever the hardware went. Stacks are private
SYSTEM save data. Within a supported payload, explicit quiet-period recoveries
recorded in the old in-memory shape still migrate to layers.
Other unresolved legacy snapshot-based ownership needs its original build to
finish recovery.

The optional engine-side receiver input for metered `s.pattern` is
`{revision,slot?,outwardHeading?,directive?}`. Slot is
`{member,forwardKm,lateralKm}`. `directive` is
`{contactId,deliveredAt,expiresAt,observationId,observedAt,estimate,boundaryKm,previous?}`;
`observationId` and `observedAt` stamp the receiver measurement actually
used to compute `boundaryKm`, not the current estimate's state epoch.
`patternEstimateStamp(contact)` from `captain-doctrine.cjs` stamps the
receiver-local fused track state, its uncertainty and contributing evidence
before propagation to the current frame. Projection clocks do not invalidate
it; changed evidence or a refit can invalidate it without advancing the last ray. Its prior qualifying
sample has `{contactId,observedAt,boundaryKm,sigmaKm}`. Phase 2/4 adapters must
source this from the entitled receiver only and set a new revision on a change.
No facet is produced by a live match in phase 1a. The getter resolves the cue
against the receiver's same-layer, delivered contact list, never a sender's
picture. The doctrine view exposes `directive.contact` (normal `ContactView`)
and `directive.observedAt`, not raw records. A mismatched or absent stamp
withholds the boundary, prior sample and observation epoch even when the ID
still resolves to a delivered track. The read memo includes the facet's
revision. `boundaryKm` and `previous` must be sampled from own/authorized
qualified estimates of the same unambiguous hypothesis, not a present/future
truth position. Unavailable frame heading is `null`, not a guessed axis.

Phase 2 may pin this lowered DTO once after ordinary draft validation; it must
not reload the library or rerun a provider during install/restore. It must check
the `format` and required rules, bind the actual post-split role hardware, and
intersect the requested program authority with the commander's explicit grant.
Check the explicit sorted `requiredCapabilities` arrays, not generated JS.
The bundle list is a conservative union across its roles, nodes and variants.
Roles name `cue-link` for assigned cue predicates and `station` for outward
aim. Node capabilities are `station` for slots, `dynamic-frame` for non-map
frames, `auto-variant` for selection rules, `nested-detach` for child nodes,
`recall` for a lead-flight gate with members or a recall verb, `command-link`
for declared verbs (`cue-link` additionally for cue/clear-cue), and
`coordinator` for dispatch rows. These descriptors name requirements, not
implemented support or grants. An unsupported requirement must not silently
install a program as if it were functional.

## Library and workshop host

`createLibrary(profileDir)` takes a directory chosen by the trusted host. It
never derives a directory from a request. Node operations:

| Call | Result |
|---|---|
| `list({cursor?,limit?})` | `{rows,count,next}`; UUID-ordered latest `{id,revision,title,roles,variantCount,updatedAt?,provenance?}`, 8 default/32 max |
| `get(id,revision)` | `{id,revision,bundle}` |
| `save({id?,expectedRevision,bundle,forkedFrom?})` | summary row; no `id` with `expectedRevision:0` creates revision 1. Optional `forkedFrom:{id,revision}` records the exact source of a new draft fork. |
| `fork(id,revision,title?)` | summary for a new UUID at revision 1; optional replacement title |
| `export(id,revision)` | self-contained portable Bundle, no ID/revision/credential/path metadata; protects the revision |
| `exportBytes(id,revision)` | exact stored JSON bytes for transport; protects the revision |
| `reference(id,revision)` | trusted host pins an exact revision for a durable reference and receives the stored Bundle |
| `import(raw)` | validates a bundle or raw JSON text and returns a new UUID at revision 1 |
| `reclaim({id,expectedRevision,scope,revision?})` | `{id,scope,revision?,removed,reclaimedBytes}`; explicit owner-only deletion |

All revisions remain immutable. A write stages an encoded revision then
durably replaces the private index; the 16 MiB profile quota covers committed
revision files and their index. A stale write returns `PATTERN_CONFLICT`; it
does not overwrite either edit. Revisions must be addressed exactly. Use a
private profile directory outside match logs, static assets and source control.
The host resolves existing ancestors and compares filesystem identities before
admitting profile capabilities; aliased or overlapping library storage cannot
be registered separately or share the match log tree.

Reads check revision length and checksum, not current pattern admission.
HTTP export and browser downloads preserve the same size-bounded portable bytes
without a trailing newline. Importing, forking, saving, or installing requires
current admission. The library stores only its current index format.

Summaries may include `updatedAt` (ISO timestamp) and library-local `provenance`
(`{kind:"import"}` or `{kind:"fork",title,revision}`). Optional node and member
`label`s and role `authoring:{intent,allowedWrites,structured?}` are portable,
author-facing metadata; none becomes a runtime order.

Reclamation requires the current head in `expectedRevision`. With
`scope:"revision"`, name one exact older `revision`; the head stays intact.
With `scope:"pattern"`, omit `revision` to remove the UUID and all its revisions.
Export and a host `reference` durably protect the selected revision under the
same lock as reclaim, before returning it. Reclaim fails with
`PATTERN_PROTECTED` if any requested revision is protected; a mixed whole-pattern
request does not partially delete anything. Protection does not expire in this version.
Revisions are never renumbered or reused. Old UUIDs/revisions return
`PATTERN_NOT_FOUND`. The byte count describes removed revision files (not
index overhead). There are no library-to-library dependencies: child
definitions are embedded and forks/imports own their copies. Actual host
references must use `reference` before publishing a retained library ID.
Later matches must also pin their own accepted content. Reclamation never
touches match saves or exported copies. The index commits first; an interrupted unlink can leave an orphan
for the next writer, not a missing file still referenced by an index.

`createGameServer({patterns:{profiles:[{directory,readCapability?,
workshopCapability}],provider?,timeoutMs?,localWorkshop?}})` configures the service.
The standalone loopback-only CLI opens one private local profile by default
(`~/.cbeams/workshop`; override `CBEAMS_PATTERN_PROFILE_DIR`).
Set `CBEAMS_PATTERN_LOCAL=0` to disable browser enrollment. An explicitly
configured library may set `CBEAMS_PATTERN_WORKSHOP_CAPABILITY` and
`CBEAMS_PATTERN_READ_CAPABILITY` (32–128 token characters). Embedded hosts
remain explicit-capability-only unless they opt in with `localWorkshop:true`
and exactly one profile. The local browser bootstrap hands out a separate,
process-lifetime capability in a same-origin fetch; it is not embedded in
HTML, menu links, or match credentials. The server verifies loopback, local
Host and Origin (when provided) before using `Authorization: Bearer <capability>`.

| Local HTTP | Payload / query |
|---|---|
| `GET /api/patterns/local` | Same-origin browser bootstrap; returns `{capability?}` |
| `GET /api/patterns` | `cursor?,limit?`; includes `compileAvailable` |
| `GET /api/patterns/get`, `GET /api/patterns/export` | `id,revision` |
| `POST /api/patterns/save` | `id?,expectedRevision,bundle,forkedFrom?:{id,revision}` |
| `POST /api/patterns/fork` | `id,revision,title?` |
| `POST /api/patterns/import` | Raw portable Bundle; the new revision summary includes `sameTitle:true` when its title already exists in this private library |
| `POST /api/patterns/reclaim` | `id,expectedRevision,scope,revision?` |
| `POST /api/patterns/compile` | `Draft + {intent,allowedWrites}` ; 202 job state |
| `POST /api/patterns/cancel` | `jobId` ; aborts an in-progress job in this workshop scope |
| `POST /api/patterns/review` | `Draft` ; structured-only review with no provider call |
| `GET /api/patterns/review` | `jobId,fixture?` |
| `POST /api/patterns/accept` | `Draft + {jobId,resultRevision}` |

Read capability is limited to list/get/export; export's only persistent effect
is revision protection. Workshop capability can also write and use jobs.
The complete HTTP body is capped at 64 KiB before parse
(so envelopes have less space for the inner bundle). All request records and
queries are closed. Errors return `{code,error,issues:[{path,actual,bound,repair}]}`;
job failures return the same `code` and `issues` inside the job's `error`.
Browser saves and compiles may send `Prefer: cbeams-outcome` to receive
expected rejections as HTTP 200 with `{ok:false,code,error,issues}`. This covers
`PATTERN_CONFLICT` on save and HTTP 400 `PATTERN_UNSUPPORTED` or
`PATTERN_INVALID` on compile. Without that preference, errors retain their
ordinary HTTP status.

## Workshop job DTOs

`Draft = {draftId,draftRevision,roleKey,bundle}`. A draft ID is a slug or UUID;
`draftRevision` is a nonnegative safe integer advanced by the editor. Each
profile/draft has one current job; a new review or compile supersedes the
old one. A replacement cancels an active provider even when capacity is full.
Only the latest replacement waits for that provider to drain; waiting counts
toward its own deadline. Unrelated drafts cannot take a saturated lane.
`createCompiler({provider?,timeoutMs?})` provides the equivalent
`compile(scope,input)`, `reviewDraft(scope,draft)`, `review(scope,jobId,fixture?)`,
`accept(scope,input)` and `close()` for trusted adapters. `scope` comes from
the authenticated host, not request data.

`compile` proposes a whole selected-role `ProgramRecipe`. `allowedWrites` uses
the exported `PatternSchema.WRITE_FIELDS`; it includes `flight` and values
such as `sensor.aim` or `laser.enabled`. Other fields' explicit policy must
remain unchanged, including removals and changed guards. Permission for an
explicit write includes only the implicit effects in the grant table:

| Grant | Included implicit writes |
|---|---|
| `laser.aim` | Native target-priority reset |
| `sensor.width` | Inherited-focus clamp |
| `deceiver.effect` | Omitted `concealBands` and `projectBands` resets |

Concealment's derived self-target requires `deceiver.signalTargetId`; the
effect grant does not authorize retargeting. Explicit band or focus settings
still require their own permission. The injected provider
receives `{format,rulesVersion,role,intent,allowedWrites,formations,fixtures}`
containing only authored data and synthetic cues/events, plus
`{signal,timeoutMs,schema}` as adapter options. Return `{program}` or
`{unsupported:"certain-missile"|"hidden-target"|"inferred-intent"}`; JSON text
is also accepted. Recognized unsupported certainty requests and typed refusals
report a nearest expressible predicate, not a guessed translation.
`fakeProvider(resultOrFunction)` is available to fixtures. No save/load calls
the provider.

Job state is `{jobId,roleKey,draftId,draftRevision,status,deadline?,remainingMs?,
resultRevision?,error?}` with `compiling|ready|failed`. Ready review adds
`{program,lowered,dispatch,fixtures}` (selected role, lead-node dispatch
descriptors and fixture names), or `{fixture}` with exact output for the named
fixture. Accept requires the latest job and its reviewed result revision, role,
and exactly the same base draft content and revision. It returns job state with
`status:"accepted"` plus the proposed `bundle`, without saving anything. The
editor can review any subsequent manual edits as a new draft and explicitly
save to the library. Failure or cancellation cannot change a library revision.

### Standing orders at a topology boundary

Module missions are assigned to selected hulls using post-reconfiguration
ownership, then their targets resolve in the owning receiver's picture.
An alias and its delivered canonical ID select the same mission regardless of
whether the module stayed aboard, separated, or transferred. Alias receipts
report normalization once; neither form moves the module itself.

Officer forecasts pair receiver evidence with the continuing hull's installed
controller and clocks. A receiver-only view without the running intercept arc
reports unavailable rather than solving a new path as if it were the same arc.
An identical live group order is treated as an omission in rehearsal, including
that unavailable status. Membership, lead and terminal-instance checks are the
same as admission. The public planning projection supplies objective total,
victory target, each side's extraction count (`objectives.score`), starting
sites, rules, time limit, decision cadence and rollout window to both commander
and receiver forecasts; it contains no hidden relic positions or occupancy.
v19 uses the side's delivered planning survey; v20 uses each receiver's bubble.
Own module serials preserve the installed evasive schedule. Missing schedule
inputs make the forecast unavailable, not a forecast with a substitute seed.

The projection applies topology before deriving trajectory inputs. Transferred
hardware, pose, velocity, mass and radius describe the same physical hull.
Installed flight progress, amendments, capture clocks and scoped cancellations
survive unless the effective edit replaces them. Receiver projections skip
topology unrelated to their hull and its participants. If a necessary peer state
is missing, rehearsal reports unavailable rather than substituting a new route.
An invalid topology draft can still show intended module ownership for editing;
its physical forecast is explicitly unavailable with the validation reason.

The shared projection feeds officer rehearsal, CURRENT, captain timeline,
escape, policy and effective-captain predicate rehearsal. Physical forecasts
use `policyView`, `hazardPreview`, `forecastSurfaceSafety`, `payloadEscapePreview`
or the captain decision-tool preview; those consume installed guidance unless
admission treats a supplied draft as a new flight. Escape, the live surface
gate and predicate-only cards do not submit new flights.

Rehearsal's `clearance` describes the effective rollout using the same
present-relic assessment as admission. An impact includes its
forecast epoch and the hull's `windowEnd`. `rejectionCodes` reports distinct
admission failures, including whole-route failures outside the rollout window;
a missing peer state instead yields explicit unavailability. `hazards.surface`
instead describes current mandatory intervention; `hazards.lossNow` assumes
an immediate loss of propulsion. No current intervention is not proof of
rollout clearance. Admission still separately checks whole autonomous routes.

Standing plots preserve the original slot indices after a partial formation
replan. The remaining slots are read-only; plot a new formation to change them.

## Phase 1a simplifications

- The first policy dictionary is intentionally finite. Hardware subjects scope
  to one local system or the selected bound role, not arbitrary sub-kits.
  Writes apply to that role's whole system. Phase 2 must reject an installation
  that would affect unrelated retained or transferred modules, or bind scoped
  native task groups explicitly. Static bearing-free base settings,
  coast/timed burn, and three own events are supported; advanced flight
  templates, multi-group sub-kit selection, and shield synchronization are
  not part of this wire vocabulary.
- Admission conservatively totals all declared doctrine fuel ceilings against
  the hull-second cap, even if a particular switch schedule would spend less.
- A prepared dispatch is a validated descriptor, not a live coordinator.
  Fixture evaluation covers the local patch and own prepared response only.
  Assignment/dwell history, rotating frames, command links, recall gates and
  workshop skirmish all remain in their later phases. The local cue uses at
  most two qualified estimates; persistent coordinator hysteresis belongs to
  its future runtime owner.
- Saved patterns remain separate from match deployment until the installation
  and deployment phases. The workshop has no default network compiler.
  Configured adapters must honor cancellation; shutdown marks jobs
  cancelled without waiting indefinitely for a broken adapter. Reviews and
  proposals are bounded memory-only (32 retained jobs, 4 concurrent provider
  calls by default); reopen/review after host restart or eviction. Only an
  explicit library save is persistent. Reclamation is explicit, never an
  automatic quota eviction. No hosted sharing or content ingestion from a
  match is offered in this phase.
