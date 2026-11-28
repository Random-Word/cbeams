# Starter findings

These are developer-authored simulation measurements, not player reflections or strategic proof. Source: `tactics-lab-starter.cjs`; eight paired seeds per variant, rules v19, 120-second maximum, two worker processes. Current games default to v20. See [retained aggregates and confidence intervals](starter-results.json).

Build: `a5493900d4d5af72e1bef6917a5179555ff7c6207a0385cd4f3e2c2525735cc9`.
Local evidence: `.test-work/tactics-lab-starter-v2/`, including source pins, exact commands and per-seed outcome hashes. The 80 engagements completed without worker failures in 59.38 seconds of batch execution, excluding source capture.
All 80 cold command/metric replays matched. The full Node suite reported 2,734 passed, zero failed, 90 skipped and two TODOs (2,826 tests). These checks do not constitute complete-world terminal-state proofs.

## Measurements

“Destroyed/lost” gives A's mean opposing purchase points destroyed and own points lost. Survival counts hulls with surviving hardware, including disabled hulls.

| Comparison, first → second | A wins / 8 | Destroyed/lost | A hull survival | Wall ms/engagement |
|---|---|---|---|---|
| Lone 39-point hull → same hardware in a pair, against B46 | 0 → 0 | 14.75/39 → 16.63/39 | 0% → 0% | 1491 → 1452 |
| Narrow .4-rad → full-circle shields, unarmed A18 against B30 | 0 → 0 | 0/6.63 → 0/18 | 100% → 0% | 2180 → 450 |
| Self-sensing A40 → same hardware with a picket, against B46 | 0 → 0 | 16.25/40 → 17.38/40 | 0% → 0% | 1319 → 1217 |
| Weapons-free → captain 2000-km range gate, A36 against B36 | 4 → 3 | 22.75/23.38 → 22.25/26.38 | 100% → 75% | 1567 → 1428 |
| Probe at 5-km → 100-km formation spacing, A36 against B37 | 0 → 0 | 15.38/34.50 → 14.88/36 | 13% → 0% | 1700 → 1326 |

Wilson 95% win intervals: 0/8 = 0–32.4%; 4/8 = 21.5–78.5%; 3/8 = 13.7–69.4%. These samples do not establish population win rates or a winner between close variants. Timing differences include early destruction: the narrow shield defender reached 120 seconds, while the full-circle defender averaged 29.65 seconds.

## Candidate guidance

* **Cover a known firing direction with focused shields.** The narrow defender survived all eight runs; B's mean damaging-pulse rate fell from 74.9% to 6.4%. Confidence: strong for this stationary, one-direction, unarmed fixture. Crossfire, turns and firing through one's own shields need separate trials.
* **Do not expect regrouping alone to fix a points or firepower deficit.** Both 39-point organizations lost all eight fights against the same 46-point pair. Splitting increased mean opposing losses by 1.88 points; the sample does not establish a general advantage. Both fleets started with useful ranged tracks and fired, unlike the r3 anecdote.
* **Allow for sensor-report delivery.** All armed hulls first had ranged tracks at .75 seconds with self-sensing and 1.25 seconds with the picket. Both organizations first fired at 2.35 seconds. This trial demonstrates a short relay delay, not picket superiority or a sufficient sensor budget for a strategic fleet.

## Limits and unresolved questions

The current engine already enforces pulse reach: weapons-free first fired at 27.15 seconds in the closing trial; the explicit captain gate fired at 27.25. We found no current evidence that weapons-free wastes out-of-reach pulses. Five gated runs reported an installed-laser fallback at 85.25–95.25 seconds after weapon loss; standing orders remained in force.

Both probe formations lost the 3-point probe in all seeds. Aggregate hit/loss differences do not establish that pooled returns absorbed specific pulses. Trace pulse-to-module encounters before teaching a decoy tactic.

The first exploratory suite, `.test-work/tactics-lab-starter-v1/`, exposed a doctrine handoff defect: native combat did not receive accepted in-turn edits. That suite's zero-fire gated results are excluded. This implementation fixes the returned changed-hull IDs and validates module writes against the incoming program's authority; it changes no laser, shield or sensing laws.

Before promoting advice, add side swaps, bearings and motion profiles, then test v20 and longer engagements. Keep the distinction between hull survival and material-score wins: the unarmed narrow-shield defender survived but lost on score. These fixtures say nothing about relic-route success or model reasoning.
