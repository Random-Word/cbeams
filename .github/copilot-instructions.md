# Targeting and weapons posture

Target any delivered non-allied contact by commander priority, subject to physical
fire-control gates. No inferred intent or closing-motion classification is required;
decoys and deceiver projections are legitimate targets. Authenticated allied hulls
and public bodies still block fire. Reuse `systems.laser.enabled` (whole ship) or
`moduleMissions[id].enabled`: weapons free by default, false holds laser fire and
its firing emissions without changing flight or target priority.

# Replay display

Follow `AGENTS.md`. Display retained accepted render frames chronologically with
private perspectives, labelled post-match truth and explicit gaps/unfinished status.
Keep live projection/cadence shared; a bounded worker owns encoding/gzip/fsync,
never physics. Publish by accepted-boundary revision; active replay is operator-only.
Capture failure preserves physics and retained prefixes, without promised reconstruction.
Optional developer reconstruction/proof checks never gate display or resume.
Resume from complete SYSTEM/native boundary saves plus commands/receipts/provider
results; check file integrity at write/restore. Preserve existing archives without
requiring their formats, source bundles or readers in new engines.

# Commander play process

Follow the shared `playerBrief`: plan extraction/denial, engagement tactics,
tactic-derived loadouts, per-fleet awareness and every hull's purpose. Record
strategy/fit during AI deployment and brief captains on intent, SA, ROE and
withdrawal before the first planning seal. Review plan drift, idle fleets,
reserves, coverage and captain orders each turn, then revise or deliberately
retain and seal. Prescribe this process, not a strategy, fleet, preset or model
invocation. Experiment budgets and AARs remain opt-in.
