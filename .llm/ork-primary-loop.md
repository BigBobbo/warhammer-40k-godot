# Baseline, then the Ork primary-scoring loop

Status: prepared 2026-12-26, waiting for wave 13 (the Godot defect fixes on `claude/epic-bell-3vao45`,
including `AI3-PATH-ENEMY`) to reach `main`. Those fixes change how the AI plays, so a baseline made
before them is thrown away.

## 1. Start condition
- `git merge-base --is-ancestor b8bfff99 origin/main` (the wave 13 train), and
- `AI3-PATH-ENEMY` is in `FIXED_DEFECT_IDS` on `origin/main`.

## 2. Baseline
`cd web && npm ci`, then from the repo root:

    node tools/ai_lab/two_sided_baseline.ts --out=bench_data/baseline_w13 --pairs=100

6 matchups x 100 pairs x 2 seats = 1200 games. Seeds 20001-20100, all 15 disposition pairings.
Commit `summary.md` / `summary.json` under `40k/tests/bench_baselines/`. Games that do not complete are
bugs: report them with their seed, do not drop them silently.

Points are uneven in the Marines / Wolves matchups (Orks 2280, Custodes 1850): compare builds with these
rows, not armies. Orks vs Custodes is 1975 vs 2000. `orks_sm`, `sw_orks`, `custodes_sw` and `sm_custodes`
`_2000_predeploy` are the seat-swapped twins of the R1 fixtures (same units and datasheets, checked).

Do not use `run_lanes.py` / `run_paired.py` for this: they do not pass `--bench-rules-profile=fixed`, so
they measure Godot-faithful play, not what a new game in the app plays.

## 3. Loop: Ork primary VP
Question: why do Orks score far less primary than their opponent (23 vs 41 against Custodes, held-out
seeds, 2026-12-24)? Diagnose from game records by mission and round first (never reached the objective /
reached and lost it / had too little OC / the mission action was not taken), then change one thing.

- Each change goes behind its own defect-switch ID, opt-in until accepted.
- Tune on seeds 30001-30030. Decide on seeds 40001-40100, which are played once per final candidate.
- Compare candidate and control on the same seeds and boards, by paired difference.
- Accept only if, on the held-out seeds against Custodes, Ork **VP margin** improves by more than 2
  standard errors, and Ork primary rises. Primary alone is not enough: it can be bought with losses.
- Then check Orks vs Space Marines and vs Space Wolves (margin must not fall by more than 2 standard
  errors), with every game completed.
- `cd web && npx tsc -b && npm test -w packages/ai` stays green.
- Record rejected ideas in `AI_IMPROVEMENT.md` too.
- Stop after 5 candidates and report, accepted or not. Nothing merges to `main` without the user.
