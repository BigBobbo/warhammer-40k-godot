# AI parity report: TS AI vs Godot AI (statistical parity plan, Phase 4.1)

Session AI1, 2026-12-22. Plan: `web/packages/ai/PARITY-PLAN.md` §3.

## Method

The plan asked for distributional parity (win %, VP, decision rates per matchup, with
intervals). The TS engine and AI turned out to be deterministic replicas of Godot's, so
the comparison is made per game, which is stronger: each Godot AI-vs-AI game is
recorded as a replay bundle (`40k/tools/parity/export_replay_bundle.gd` via
`run_batch.sh`: initial state, seeds, every action with its state hash, final state).
The TS AI then plays the same game from Godot's initial state and seeds
(`web/packages/ai/scripts/parity-games.ts`, the `bench-games.ts` set-up: no recorded
action is fed to TS, both seats are the TS AI). Compared per game:
- the final state hash (`NetworkManager.compute_state_hash`);
- VP per player, winner, rounds;
- stratagem-window decisions used.
On a mismatch the script locates the first divergence by the per-action hashes.
Distributions then follow trivially from the per-game agreement.

- **Out of sample: 24 fresh games.** The 24 codex configurations of `40k/tools/parity/batch-matrix.json`
  (4 army pairings × 6: all 15 official 11e mission maps, 6 deployment types,
  dispositions as in the matrix) with NEW seeds: 5001–5024, the recorded batch seed + 1000.
  Recorded with Godot 4.4.1 at commit `6abb8524f` (clean 40k/ tree), `--bench-11e`,
  `--jobs 3`, 5–19 min per game.
- **In sample:** the 18 recorded bundles (`web/packages/engine/test/fixtures/replay`:
  14 codex + 4 codex-free).
- **TS build:** `claude/w40k-ai1-shooting` @ `e37cf66af` (+ the parity scripts) merged with
  Y1 `e584ab9f2`, Y3 `d7ec05c45`, Z1 `ed0e8bd5d` (the full-game recipe; the scratch
  conflict resolutions are listed in the AI1 → AI2 message of 2026-12-22).
- **Reproduce:** `bash 40k/tools/parity/run_batch.sh --matrix=<fresh matrix> --out=DIR --jobs=3`,
  then `cd web/packages/ai && node scripts/parity-games.ts --json=OUT DIR/*.json.gz` and
  `node scripts/parity-report.ts OUT`.

## Results

### Fresh seeds (out of sample)

| game | complete | final hash | VP Godot | VP TS | winner G/TS | windows used G/TS | first divergence |
|---|---|---|---|---|---|---|---|
| n01_cvo_disruption_vs_disruption_1_5001 | yes | MATCH | 87-28 | 87-28 | P1/P1 | 18/18 |  |
| n02_ovo_disruption_vs_priority_assets_3_5002 | yes | MATCH | 57-22 | 57-22 | P1/P1 | 5/5 |  |
| n03_cvo_disruption_vs_purge_the_foe_2_5003 | yes | MATCH | 89-17 | 89-17 | P1/P1 | 18/18 |  |
| n04_ovo_disruption_vs_reconnaissance_2_5004 | yes | MATCH | 77-31 | 77-31 | P1/P1 | 9/9 |  |
| n05_cvo_priority_assets_vs_priority_assets_1_5005 | yes | MATCH | 83-61 | 83-61 | P1/P1 | 20/20 |  |
| n06_cvc_priority_assets_vs_reconnaissance_1_5006 | yes | MATCH | 50-63 | 50-63 | P2/P2 | 26/26 |  |
| n07_ovo_purge_the_foe_vs_priority_assets_3_5007 | yes | MATCH | 39-77 | 39-77 | P2/P2 | 2/2 |  |
| n08_ovc_purge_the_foe_vs_purge_the_foe_1_5008 | yes | MATCH | 26-88 | 26-88 | P2/P2 | 21/21 |  |
| n09_ovc_purge_the_foe_vs_reconnaissance_1_5009 | yes | MATCH | 12-78 | 12-78 | P2/P2 | 11/11 |  |
| n10_ovc_reconnaissance_vs_reconnaissance_3_5010 | yes | MATCH | 56-53 | 56-53 | P1/P1 | 18/18 |  |
| n11_cvc_take_and_hold_mirror_2_5011 | yes | MATCH | 66-61 | 66-61 | P1/P1 | 35/35 |  |
| n12_ovo_take_and_hold_vs_disruption_1_5012 | yes | MATCH | 71-80 | 71-80 | P2/P2 | 7/7 |  |
| n13_cvc_take_and_hold_vs_priority_assets_2_5013 | yes | MATCH | 55-69 | 55-69 | P2/P2 | 49/49 |  |
| n14_cvc_take_and_hold_vs_purge_the_foe_2_5014 | yes | MATCH | 56-55 | 56-55 | P1/P1 | 31/31 |  |
| n15_cvc_take_and_hold_vs_reconnaissance_1_5015 | yes | MATCH | 52-56 | 52-56 | P2/P2 | 25/25 |  |
| n16_ovc_disruption_vs_disruption_3_5016 | yes | MATCH | 45-78 | 45-78 | P2/P2 | 22/22 |  |
| n17_cvo_disruption_vs_reconnaissance_3_5017 | yes | MATCH | 87-35 | 87-35 | P1/P1 | 16/16 |  |
| n18_ovo_priority_assets_vs_priority_assets_2_5018 | yes | MATCH | 69-45 | 69-45 | P1/P1 | 5/5 |  |
| n19_cvo_purge_the_foe_vs_priority_assets_1_5019 | yes | MATCH | 61-43 | 61-43 | P1/P1 | 17/17 |  |
| n20_ovc_purge_the_foe_vs_reconnaissance_3_5020 | yes | MATCH | 66-82 | 66-82 | P2/P2 | 19/19 |  |
| n21_cvc_reconnaissance_vs_reconnaissance_1_5021 | yes | MATCH | 63-70 | 63-70 | P2/P2 | 28/28 |  |
| n22_ovo_take_and_hold_mirror_1_5022 | yes | MATCH | 72-61 | 72-61 | P1/P1 | 2/2 |  |
| n23_cvo_take_and_hold_vs_disruption_3_5023 | yes | MATCH | 79-21 | 79-21 | P1/P1 | 19/19 |  |
| n24_ovc_take_and_hold_vs_priority_assets_3_5024 | yes | MATCH | 46-75 | 46-75 | P2/P2 | 26/26 |  |

| aggregate | value | 95% interval |
|---|---|---|
| games complete (TS) | 24/24 | |
| final state hash identical | 24/24 (100.0%) | 85.8% – 100.0% (Clopper-Pearson) |
| same winner | 24/24 | 85.8% – 100.0% |
| P1 win rate Godot / TS | 13/24 / 13/24 | |
| mean abs. difference of VP margin (TS − Godot) | 0.00 VP | |
| stratagem windows used Godot / TS | 449 / 449 | |

### Per army pairing (fresh seeds; Godot and TS are identical game by game)

| pairing (P1 vs P2) | games | P1 wins | mean VP P1 | mean VP P2 | windows used / game | identical (hash) |
|---|---|---|---|---|---|---|
| custodes vs orks | 6 | 6/6 | 81.0 | 34.2 | 18.0 | 6/6 |
| orks vs orks | 6 | 4/6 | 64.2 | 52.7 | 5.0 | 6/6 |
| custodes vs custodes | 6 | 2/6 | 57.0 | 62.3 | 32.3 | 6/6 |
| orks vs custodes | 6 | 1/6 | 41.8 | 75.7 | 19.5 | 6/6 |

### Recorded bundles (in sample)

| aggregate | value | 95% interval |
|---|---|---|
| games complete (TS) | 18/18 | |
| final state hash identical | 18/18 (100.0%) | 81.5% – 100.0% (Clopper-Pearson) |
| same winner | 18/18 | 81.5% – 100.0% |
| P1 win rate Godot / TS | 6/18 / 6/18 | |
| mean abs. difference of VP margin (TS − Godot) | 0.00 VP | |
| stratagem windows used Godot / TS | 352 / 352 | |

### Combined

42/42 full games (24 out of sample + 18 in sample) end in the identical final state:
same VP, winner, and stratagem-window decisions (801 windows used, all identical).
95% Clopper-Pearson interval for the per-game identity rate: 91.6% – 100%.

## Divergences

None. No game needed a root cause, and no decider changed. The copied Godot defects
(`.llm/godot-defects-copied.md`) are reproduced, as intended; the one exam-level known
divergence, sec02 (10e primary fallback, plan §10.1), does not occur in games built by the
mission set-up, which always carry 11e cards.

## Scope and caveats

- **Same-version comparison:** the TS port is measured against the Godot commit it was ported from. A
  later Godot AI change needs new bundles: re-run the two commands above.
- **Army coverage:** all games use the Orks / Custodes 2000-point fixtures of the batch
  matrix. Space Wolves / Space Marines AI games are not covered (no bundles yet).
- **Decision rates:** with every game identical, every per-decision rate (charges declared,
  targets chosen, overwatch used, ...) is identical too; they are not tabulated separately.
- **Speed:** TS replays take 6–15 s per game on one core with this build
  (Phase 4 target ≤ 0.4 s / game; see the perf reports).
