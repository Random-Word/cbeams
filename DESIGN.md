---
name: cbeams
description: Holographic CIC instruments for a two-dimensional space-tactics map.
colors:
  accent: "#00e5ff"
  own: "#348aff"
  enemy: "#ff367d"
  amber: "#ffbd38"
  violet: "#b482ff"
  valid: "#53ffa8"
  bad: "#ff7854"
  bg: "#02090f"
  panel: "#061521d9"
  instrument: "#041521d9"
  ink: "#d4f9ff"
  muted: "#8cc6d7"
  dim: "#6198ae"
  line: "#17576b"
  line2: "#258ca6"
  relic-ink: "#baabed"
  field: "#08151b"
  select-bg: "#061925c9"
  hover-bg: "#153038"
  primary-hover: "#a6faff"
  module-drive: "#d7e9ed"
  module-sensor: "#69daca"
  module-laser: "#efa17c"
  module-shield: "#8cadf0"
  module-deceiver: "#ce91c8"
  module-warhead: "#dfc273"
typography:
  display:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "22px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "0.05em"
  title:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "0.05em"
  body:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.4
  number:
    fontFamily: '"IBM Plex Mono",ui-monospace,Menlo,monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
  map-label:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "12px"
    fontWeight: 500
  help:
    fontFamily: '"IBM Plex Sans Condensed","Arial Narrow",sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  square: "0px"
spacing:
  "2": "2px"
  "3": "3px"
  "4": "4px"
  "5": "5px"
  "6": "6px"
  "8": "8px"
  "10": "10px"
  "12": "12px"
  "14": "14px"
  "16": "16px"
  "18": "18px"
  "24": "24px"
components:
  button-start:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.bg}"
    rounded: "{rounded.square}"
    padding: "6px 16px"
  button-start-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.bg}"
  button-deploy:
    backgroundColor: "#06271fd9"
    textColor: "{colors.valid}"
    rounded: "{rounded.square}"
    padding: "6px 14px"
  button-seal:
    backgroundColor: "#06271fcc"
    textColor: "{colors.valid}"
    rounded: "{rounded.square}"
    padding: "7px"
  button-icon:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "{spacing.5}"
    height: "30px"
    width: "30px"
  button-icon-hover:
    backgroundColor: "{colors.hover-bg}"
    textColor: "{colors.accent}"
  field:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "7px"
    typography: "{typography.body}"
  combobox:
    backgroundColor: "{colors.select-bg}"
    textColor: "{colors.accent}"
    rounded: "{rounded.square}"
    padding: "4px 8px"
  layer-strip:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "3px 6px"
    typography: "{typography.label}"
  layer-strip-selected:
    backgroundColor: "#006b9c60"
    textColor: "{colors.ink}"
  module-bubble:
    backgroundColor: "#031e34"
    textColor: "#5ac7ff"
    height: "30px"
    width: "30px"
  selected-callout:
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "12px 14px"
    width: "278px"
  tooltip:
    backgroundColor: "#08161ff5"
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "7px 10px"
---

# Design System: cbeams

## Overview

**Creative North Star: "The Holographic CIC"**

Use the fine luminous geometry of early science-fiction vector/holographic CG,
including the original *Ghost in the Shell* film. Give players a dark,
information-dense tactical instrument with enough negative space to read its
map, trajectories and evidence.

Keep the playable geometry two-dimensional. Use hard-light glass for compact
controls, sharp cores with restrained halos for active geometry, and unglowed
hairlines for reference geometry. Reject fake altitude, parallax, cockpit frames,
scanlines, glitch effects and excessive bloom.

**Key Characteristics:**
- Near-black field with role-specific luminous colour.
- Square glass instruments; circular hardware bubbles and geometric map marks.
- Condensed interface type and monospaced measurements.
- Content-sized overlays and ship-anchored command callouts.

This is an incumbent-source record, not a redesign. Frontmatter values are
normative; [.impeccable/design.json](.impeccable/design.json) extends them with
glass, shadows, motion and component specimens. Its generated tonal ramps are
preview metadata, not additional production palette tokens.
Sources: [tactical-ui.css](tactical-ui.css) / [tactical-ui.js](tactical-ui.js),
[system.css](system.css) / [system.html](system.html) / [system.js](system.js),
[replays.css](replays.css) / [replays.html](replays.html) / [replays.js](replays.js)
and [spec.html](spec.html#map-key). Relic Run loads shared CSS after its adapter;
replays load their adapter after shared CSS. Preserve that cascade.
See [PRODUCT.md](PRODUCT.md) for product context and [AGENTS.md](AGENTS.md) for
interaction, information-boundary, engine and acceptance rules.

## Colors

Use saturated signal colours against blue-black surfaces, with pale cool ink for
readable text. Keep each signal attached to its existing meaning.

### Primary
- **Holographic Cyan** (`accent`): actions, focus, selection brackets and instrument headings.
- **Ice Flash** (`primary-hover`): the filled cyan start action's hover state.

### Secondary
- **Allied Electric Blue** (`own`) and **Enemy Red-Magenta** (`enemy`): fleet affiliation and delivered threat marks.
- **Orbital Amber** (`amber`): stars, gateways and important time markers.
- **Planets and moons**: filled blue (`#8ec9eb` rim) and blue-grey (`#b2c8d6` rim) discs at the map clock. Use faint hollow dashed rings for forecasts and cyan dashed tracks for orbit drafts.
- **Intelligence Violet** (`violet`): intelligence, cargo and post-match truth framing.
- **Confirmation Green** (`valid`): deployment, sealing and capture progress.
- **Fault Coral** (`bad`): invalid budgets, failures and corrective warnings.
- **Pale Relic Violet** (`relic-ink`): shared candidate/fix glyphs and capture hardware. This is a real source exception to the base intelligence violet.
- **Hardware tints** (`module-*`): drive ice, sensor mint, laser peach, shield periwinkle, deceiver mauve and warhead gold. Preserve the shared glyph table's colours rather than recolouring all hardware cyan.

### Neutral
- **Deep Space** (`bg`): page field; **Panel Blue-Black** (`panel`) and **Instrument Blue-Black** (`instrument`): translucent backing.
- **Ice Ink** (`ink`), **Muted Signal** (`muted`) and **Dim Signal** (`dim`): main text and descending reference emphasis.
- **Reference Teal** (`line`) and **Interactive Teal** (`line2`): separators and input/list strokes.
- **Field Black** (`field`), **Select Glass** (`select-bg`) and **Hover Teal** (`hover-bg`): control surfaces.

**The Signal Role Rule.** Preserve affiliation, intelligence and confirmation
colours; add shape or text for state instead of relying on colour alone.

## Typography

**Display / Body Font:** IBM Plex Sans Condensed, with Arial Narrow and sans-serif fallbacks.
**Label/Mono Font:** IBM Plex Mono, with ui-monospace, Menlo and monospace fallbacks.

Use condensed type for names and interface labels; use mono for numeric inputs,
time, velocity, delta-v, budgets, inventories and reference identifiers. Both use
tabular numerals. The shared self-hosted WOFF2 set provides sans weights
(400 / 500 / 600) and mono weights (400 / 500), with `font-display: swap` and no
synthetic faces.

### Hierarchy
- **Display:** specification title and large replay result; no persistent title on the playing map.
- **Title:** uppercase instrument headings with the frontmatter tracking.
- **Body:** working labels and controls; strong text uses the installed semibold face.
- **Label:** secondary labels, compact groups and metadata.
- **Number / Map label:** mono readouts and medium sans map names respectively.
- **Help:** reading prose in help/specification, limited to (70ch); the specification container is (900px) wide.

The working size scale is (11 / 13 / 16 / 22px), with a separate (12px) data/map
size and (14px) help text. Do not shrink functional text below (11px).

## Layout

Support desktop mouse/trackpad and keyboard at a minimum viewport of
(1920 × 1080). The code fits overlays with viewport clamps; those clamps do not
constitute a supported mobile layout.

Give the map the viewport. Float bounded, content-sized instruments over it
instead of reserving full-height columns. Use edge offsets of (8–12px), compact
gaps drawn from the frontmatter's observed spacing steps, and instrument padding
of (12px 14px). There is no universal eight-pixel grid.

Relic Run's assembly instrument is (340px) wide, with a (156px) ship rail and
(230px) anchored module overlays. Its compact doctrine/select, help and explicit
load row sits above the purchase glyphs; the default instrument is (124px) tall.
Tactics stay in hover/focus help, not subtitles. Loading is undoable and never deploys.
The selected planning callout uses the
frontmatter width and docks near the selected ship, clear of its hull and
trajectory; keep its position stable during an edit. Ship rail tokens vary from
(30–60px), independent of their physical pose. Keep Flight, Relic and Layer verb
groups in order; groups may wrap as units.

Place camera tools at the upper left, menu/help glyphs at the upper right,
layer navigation at the right edge, and commitment at the lower right. Use no
persistent playing-view header, game title or scenario chooser. Replay has its
own compact tool row and centred transport (maximum 900px), with bounded
selection/result instruments. Read-only specification pages retain their
document navigation and print layout.

**The Content Boundary Rule.** End an instrument at its content; do not add
empty panel tails or turn short controls into opaque full-height sidebars.

## Elevation & Depth

Use square hard-light glass with dark backing, a fine cyan upper edge and a
structural shadow. The shared glass is
`linear-gradient(180deg,#0a2a3ae8,#04121cf5)`, with
`backdrop-filter: blur(10px) saturate(1.3)`. Reserve luminous halos for active
marks and headings; keep the two-dimensional map free of simulated perspective.

### Shadow Vocabulary
- **Glass instrument** (`0 12px 30px -10px #000c`): floating panels, menus and dialogs.
- **Glyph core and halo** (`drop-shadow(0 0 1.2px currentColor) drop-shadow(0 0 5px color-mix(in srgb,currentColor 55%,transparent))`): shared SVG glyphs.
- **Heading halo** (`0 0 8px #00e5ff66`): instrument titles.
- **Hover halo** (`0 0 5px #00e5ff55`): eligible hovered controls.
- **Deployment halo** (`0 0 7px #53ffa822`): the deploy action.

“Glow level 2” describes the intended restrained tier; no scalar glow-level token
exists. Canvas strokes use a (5px) blur at (55%) colour, followed by an unblurred
core pass; map text uses a (6px) blur at (35%). Shared reference/secondary/primary
stroke weights are (1 / 1.5 / 2px); gateway marks use the reference weight.

Cross-layer projections use (40%) alpha and no glow. Selected cross-layer body
targets are an explicit code exception at (65%) alpha and (1.2px) strokes.
Reference orbits remain unglowed, including these brighter target references.

Module overlays use `opacity` and `transform` transitions
(`150ms ease`, a 6px entry offset). A successful seal uses one confirmation
(`400ms cubic-bezier(.16,1,.3,1)`). Respect `prefers-reduced-motion`: remove
animations/transitions and smooth scrolling; replay also disables position
interpolation without disabling playback.

Use `TacticalUI.frameRect` to pad a control overlay evenly before clipping it
to the viewport. For a growing frame, animate a single pixel `inset`,
`outline-offset`, or shadow spread, not `scale()`: a wide button would grow
farther sideways and its stroke would distort. Keep an effective
`prefers-reduced-motion: reduce` reset in the same stylesheet, including on
animated pseudo-elements. `npm run lint` checks these rules across root CSS files.

**The Sharp Core Rule.** Retain a crisp geometric stroke beneath its halo;
do not glow reference geometry or substitute bloom for legibility.

## Shapes

Use square corners on rectangular controls and containers. The CSS radius
primitive is zero; the frontmatter expresses it as a dimension. Circular radio
marks, module bubbles and ship tokens are geometric exceptions, not rounded
cards. Use thin strokes, open brackets, diamonds, triangles and chevrons; avoid
decorative nested frames.

The shared map glyph vocabulary is:
- **Star:** filled disc within a concentric ring.
- **Planet:** circle with one equatorial line.
- **Moon:** smaller partial ring, open on the right.
- **Gateway:** paired upward chevrons for a higher-numbered/deeper layer; paired downward chevrons for a lower-numbered/shallower layer.
- **Candidate:** open pale-violet corner brackets.
- **Delivered fix:** closed pale-violet diamond around, not instead of, the body glyph.

Keep body/gateway marks amber. Use the shared SVG paths and canvas tracers rather
than introducing another icon family. Typical control glyphs are (18px) with
(1.45px) rounded-cap/join SVG strokes; contextual menus use (17px) glyphs and
several compact annotations use (16px). Inline inventory and leg badges use
smaller (13–15px) glyphs, another exception to the summary's 16–18px range.

## Components

### Buttons
Small vector controls, with colour-fill reserved for the existing action variants.
- **Shape:** square; shared icon target (30 × 30px). Relic Run mission buttons narrow to (28px); replay targets expand to (32px).
- **Primary:** cyan-filled start action; green deploy/seal actions. Use their separate frontmatter variants, not one generic primary button.
- **Secondary:** transparent icon controls. Hover adds teal backing/cyan emphasis; pressed icons add a stroke and tonal backing.
- **Focus:** `2px solid var(--accent)` with a (2px) offset.
- **Unavailable:** the shared helper uses `aria-disabled`, accessible descriptions and tooltips listing all reasons; it leaves controls focusable and dims them to (45%). Source exceptions remain: busy/trajectory-editor paths still use native disabling; the active layer eye dims to (35%).
- **Size exceptions:** checkbox/radio and callout grip targets are (24px); module purchase buttons are (38px) high. Do not describe the implementation as uniformly 28–32px.

### Chips
Circular, tangible module bubbles inside ship groups. Use the adapter's blue
surface/stroke, the hardware-specific glyph tint, and a cyan hover stroke.
Selection/pickup adds a (2px) cyan outline; valid drop feedback uses green.
Keep the circular silhouette in the sidecar, outside the rectangular radius scale.

### Cards / Containers
Use glass for callouts, bounded edge instruments, menus and dialogs. Lead with a
cyan top stroke and the glass shadow; avoid nested cards. The selected-ship
callout has a fine unglowed cyan tether when separated from its subject, a move
grip, re-dock/close glyphs, and fixed Flight / Relic / Layer command groups.

Modal dialogs share a 2px cyan top rule, 8px registration ticks and a ruled
title band with a reserved close-button column. Footer bars keep quiet secondary
actions on the left and one primary or coral destructive action on the right.
The simulation result uses a full-width forward action above its utility row;
when no next simulation exists, the utility row sits directly under the header.

### Inputs / Fields
Use square blue-black fields, cool ink, a fine interactive-teal stroke and compact
padding. Numeric inputs use mono. Shared comboboxes instead use a bottom stroke,
cyan text and a small chevron; their glass list has a cyan active outline and a
green diamond beside the selected option. Use the shared focus ring.
Keep local validation errors visible; setup invalid fields use the existing
coral-red stroke (`#ff5366`), not an invented universal error tint.

### Navigation
Use labelled menu disclosures and accessible map glyph controls. Layer strips
combine scale text, blue own-ship triangles, enemy diamonds and amber gateway
ticks. The active strip's implemented fill is the frontmatter's selected variant,
with pale ink and a cyan edge; layer eyes show explicit on/off state.

### Tooltips
Compact square dark overlays with an interactive-teal border, (270px) maximum
width and preserved line breaks. Provide the same explanation on hover and
focus. Use icons, short labels, keyboard-focusable `?` help and
[spec.html](spec.html) instead of explanatory subtitles. Visible sentences belong
to errors, warnings and consequential state, not decorative captions.

### Trajectories and replay
Draw standing orders solid, drafts dashed with triangle badges, and sealed
orders solid with ship-local locks. Preserve these non-colour distinctions.
Keep velocity/course/unit annotations beside vectors. Replay uses the same
glyphs and glass, a rectangular scrub thumb and colour/shape-coded past-event
ticks. Frame truth mode in violet and label it `TRUTH · post-match`; label
unfinished results in amber. Follow the chronological/evidence rules in
[AGENTS.md](AGENTS.md), rather than redefining them here.

## Do's and Don'ts

### Do:
- **Do** reuse shared palette roles, glyphs, type stacks and instrument styles.
- **Do** keep map geometry two-dimensional and protect it from oversized overlays.
- **Do** retain sharp luminous cores, unglowed references and the documented cross-layer alpha exception.
- **Do** pair colour with glyph shape/text, show keyboard focus, and respect reduced motion.

### Don't:
- **Don't** add fake altitude, parallax, cockpit frames, scanlines, glitches or excessive bloom.
- **Don't** add explanatory subtitles; use hover/focus tooltips, `?` help or the specification.
- **Don't** replace bounded glass instruments with full-height sidebars or nested decorative cards.
- **Don't** recolour shared pale-violet evidence marks or hardware tints to match a simplified palette summary.
