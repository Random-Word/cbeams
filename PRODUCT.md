# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Human players.** The author and friends, playing human vs human (two browser tabs or machines) or human vs AI commander. They plan fleets, plot orbits and intercepts, and read imperfect evidence about an opponent they cannot see directly.
- **AI-player researchers.** The author running experiments in which AI models play full matches through the same interface contract, followed by after-action reflections and chronological replay audits.

Both audiences are first-class. The human UI is also the reference controller for judging AI play.

## Product Purpose

cbeams is a 2D modular space-tactics game about imperfect information, fleet composition and simultaneous sealed orders. Relic Run is the primary scenario: fleets enter a layered star system, find relics on planets and moons, capture them and extract them through gateways. Success means matches where good inference, fleet design and planning beat luck, and where humans and AI can play each other fairly.

## Positioning

Human and machine controllers receive the same private observations and issue the same commands. No UI convenience reveals hidden truth or changes simulation rules. Evidence arrives with light-speed and sensor delays; the map shows only what has been delivered, with its uncertainty and age.

## Operating Context

New Relic Run games use rules version 20 (fleet contact bubbles): 125 points by default (25–300 in
steps of 5), public starting relic body sites and exact-budget deployment.
Optional hand-designed fleet doctrines exist at 75, 125, 200 and 300 points;
other budgets use a fitted proposal, not a scaled doctrine.
Players can choose hidden sites, a simulated time limit or an experimental
pacing profile in New game. At a time limit, rank extractions, then destroyed
opponent non-warhead purchase points, then draw. Warheads score zero, including
undetonated casualties. Preserve existing archive files; their formats do not constrain new games.
Every module has mass 1 (hulls 0); v17 doubles rated drive force to 1.1.
Ordinary armed or cargo hulls sit near 0.64–0.68 km/s², light craft faster.
The map is half-size: a 4,000,000 km extraction radius and 3,600,000 km
normal-alignment arrival radius, with halved gateway anchors and orbital radii.
Body periods and local acquisition physics remain unchanged. Excavation takes
3,600 seconds plus 300 seconds coupling.
A flight leg may use emergency power: 1.5× rated drive force, heating each
drive toward a per-drive burnout risk (short sprints fairly safe, ten minutes
sustained very likely to lose drives).

- Played in a desktop browser against a local server (`node game-server.cjs`) or a hosted server.
- Setup offers Human or AI commander when the server supports AI. Hosted human games start with a one-time invite link; local human games can use a second tab.
- Matches save complete accepted SYSTEM/native boundaries; chronological replay displays retained accepted render frames and labels gaps.
- AI experiments opt into persistent-controller same-context debriefs; those do not gate ordinary play or resume.

## Capabilities and Constraints

- Fleet assembly from purchased modules, an explicit deployment step, then simultaneous planning turns with sealed orders.
- Layered space (L0 normal, deeper folded layers) connected by gateways. Orbital mechanics run on bodies and ships.
- Victory: extract the target number of relics. With an optional game time limit: more extractions wins, then more enemy materiel destroyed at purchase points (warheads count 0), otherwise a draw.
- Desktop only: mouse/trackpad and keyboard, minimum viewport 1920×1080. Mobile and smaller viewports are unsupported.
- Dependency-free browser JavaScript and Node CommonJS. Preserve existing archives without requiring old formats or readers in new engines.

## Brand Commitments

- Name: cbeams.
- In-universe framing: a holographic tactical instrument in a ship's CIC, not a web dashboard.

## Evidence on Hand

- Rules and help: `spec.html`. Engineering and design rules: `AGENTS.md`.
- Match archives and replays under the configured log directory. Do not delete or rewrite existing archives.
- No public users, testimonials or release materials exist. Do not invent them.

## Product Principles

1. **Fair information.** Every player, human or AI, sees only delivered evidence. Hidden truth appears only in labelled post-match views.
2. **Attention is the scarcest resource.** Show what the current decision needs, near the object it concerns. Reference material lives in help and tooltips.
3. **Simultaneous, deliberate planning.** Planning is paused. Orders are explicit, reviewable and sealed. Nothing issues orders implicitly.
4. **Honest replay.** Replays are chronological and spoiler-free until reached. Unfinished games are labelled as unfinished.
5. **Play with friends.** Human vs human and human vs AI matches should be easy to start and fair to both sides.

## Accessibility & Inclusion

- Every action has a keyboard equivalent. Icon controls have accessible names.
- Meaning is never encoded by colour alone.
- Disabled controls stay visible and focusable and explain every reason they are unavailable.
- Respect `prefers-reduced-motion`.
