# AI-vs-AI refusal sweep (AI2)

Tool: `web/packages/whatif/scripts/ai-refusal-sweep.ts`, core `scripts/ai-sweep-core.ts`. Root: orks-vs-custodes (calc live table), AI4 driver on both seats, seeds 1-50, full 5 rounds. "swap" flips the table's side → player mapping. The regression net is `whatif/test/ai-refusal-sweep.test.ts` (fixed profile, seeds 1-10, both seat orders; ceilings in `test/fixtures/ai-sweep-ceilings.json`, all 0 now).

- **refused**: the engine refused an AI action. The driver recovers in every case.
- **off-list**: the engine accepted an AI decision whose type the phase lists elsewhere but not in that state (Y1's human-game "ai-illegal-move").
- **stall**: the game didn't reach game end.
- Desyncs don't apply: the sweep runs in one process.

## Totals (2026-12-25, epic-bell a7d4ea926 after the wave-10 train + AI2-CHARGE-VALIDATE)

| Profile | Refused | Games with a refusal | Off-list | Stalls |
|---|---|---|---|---|
| fixed | 1 | 1/50 | 0 | 0 |
| fixed-swap | 0 | 0/50 | 0 | 0 |
| faithful | 263 | 49/50 | 164 | 0 |
| faithful-swap | 251 | 48/50 | 139 | 0 |

History, fixed profile (normal / swap):

| Step | Refused | Off-list |
|---|---|---|
| before dd6e576d1 | 123 / 148 | n/a |
| dd6e576d1 (AI2 fight-move / HI coherency) | 76 / 102 | n/a |
| ae063c7a8 (AI2 HI mode, charge solid terrain, charge-fail listed) | 73 / 98 | 236 / 180 |
| epic-bell a7d4ea926 (Y6-16, AI3 movement switches, AI4-REROLL-DOUBLE) | 1 / 2 | 0 / 0 |
| + AI2-CHARGE-VALIDATE | 1 / 0 | 0 / 0 |

## Fixed profile: what is left

- seed 27 R5 MOVEMENT STAGE_MODEL_MOVE U_BATTLEWAGON_A: Dense terrain blocks this model's path (rule 13.06): generator-38. Owner: AI3. Dump: `.llm/evidence/ai2-sweep/ai3-stage-dense-generator-s27.json.gz`.

## Faithful profile

Unchanged by every fix, as intended: every switch is fixed-profile only, so faithful games replay Godot. The faithful-only kinds are the ones the fixed profile's switches cover:
- AI2: AI2-C1, OVAL-CONSOLIDATE, PILEIN-TARGETS, FIGHT-MOVE-COHERENCY, HI-COHERENCY, HI-MODE, CHARGE-SOLID-TERRAIN, CHARGE-FAIL-LISTED, CHARGE-VALIDATE
- Y6-16
- the AI3 movement switches
- AI4-REROLL-DOUBLE

Reproduce: `cd web/packages/whatif && node scripts/ai-refusal-sweep.ts --profile fixed|faithful [--swap] --seeds 1-50 --out <dir>`
