# AI-vs-AI refusal sweep (AI2)

Tool: `web/packages/whatif/scripts/ai-refusal-sweep.ts`, core `scripts/ai-sweep-core.ts`. Root: orks-vs-custodes (calc live table), AI4 driver on both seats, seeds 1-50, full 5 rounds. "swap" flips the table's side → player mapping. The regression net is `whatif/test/ai-refusal-sweep.test.ts` (fixed profile, seeds 1-10, both seat orders; ceilings in `test/fixtures/ai-sweep-ceilings.json`).

- **refused**: the engine refused an AI action. The driver recovers in every case.
- **off-list**: the engine accepted an AI decision whose type the phase lists elsewhere but not in that state (Y1's human-game "ai-illegal-move").
- **stall**: the game didn't reach game end.
- Desyncs don't apply: the sweep runs in one process.

## Totals (2026-12-24, AI2 branch after the AI2-HI-MODE / AI2-CHARGE-SOLID-TERRAIN / AI2-CHARGE-FAIL-LISTED commit)

| Profile | Refused | Games with a refusal | Off-list | Stalls |
|---|---|---|---|---|
| fixed | 73 | 26/50 | 236 | 0 |
| fixed-swap | 98 | 34/50 | 180 | 0 |
| faithful | 263 | 49/50 | 164 | 0 |
| faithful-swap | 251 | 48/50 | 139 | 0 |

History, fixed profile (normal / swap): 123 / 148 (before dd6e576d1) → 76 / 102 (dd6e576d1) → 73 / 98 (this table).

## Fixed profile: what is left, by owner

All the off-list findings in the fixed profile are FIGHT decisions taken while `awaiting_counter_offensive` is still open: the refused dead-bodyguard USE_COUNTER_OFFENSIVE (Y6) leaves the window open. Y6's fix should clear them.

| Kind | fixed | fixed-swap | Owner |
|---|---|---|---|
| FIGHT · USE_COUNTER_OFFENSIVE · U_SHIELD_CAPTAIN_B is an attached character — select its bodyguard; the Attached | 24 | 22 | Y6 |
| FIGHT · PILE_IN · U_SHIELD_CAPTAIN_B is an attached character — the Attached unit piles in as one  | 21 | 24 | Y6 |
| MOVEMENT · STAGE_MODEL_MOVE · Dense terrain blocks this model's path (rule #): catwalk# | 7 | 11 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Model m# would exceed movement cap: #" > #" | 10 | 4 | AI3 |
| FIGHT · USE_COUNTER_OFFENSIVE · U_WARBOSS_A is an attached character — select its bodyguard; the Attached unit c | 6 | 4 | Y6 |
| MOVEMENT · CONFIRM_UNIT_MOVE · Unit coherency broken: # model(s) out of coherency — every model must be within  | 0 | 8 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Dense terrain blocks this model's path (rule #): corner#ruin#left# | 2 | 4 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Cannot end move on top of another model | 2 | 3 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Model cannot be placed beyond the board edge | 0 | 4 | AI3 |
| MOVEMENT · DECLINE_COMMAND_REROLL · Not awaiting a Command Re#roll decision | 0 | 4 | AI4 |
| FIGHT · USE_COUNTER_OFFENSIVE · U_SHIELD_CAPTAIN_A is an attached character — select its bodyguard; the Attached | 1 | 2 | Y6 |
| FIGHT · PILE_IN · U_WARBOSS_A is an attached character — the Attached unit piles in as one unit th | 0 | 3 | Y6 |
| MOVEMENT · BEGIN_FALL_BACK · unit not on the battlefield | 0 | 2 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Cannot move through Monster or Vehicle models | 0 | 1 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Dense terrain blocks this model's path (rule #): corner#ruin#left#, catwalk# | 0 | 1 | AI3 |
| MOVEMENT · STAGE_MODEL_MOVE · Dense terrain blocks this model's path (rule #): corner#ruin#balanced#left# | 0 | 1 | AI3 |

## Faithful profile

Every kind that appears only in the faithful profile is one the fixed profile's switches cover: AI2-C1, AI2-OVAL-CONSOLIDATE, AI2-PILEIN-TARGETS, AI2-FIGHT-MOVE-COHERENCY, AI2-HI-COHERENCY, AI2-HI-MODE, AI2-CHARGE-SOLID-TERRAIN, AI2-CHARGE-FAIL-LISTED, and Y6's SKIP_UNIT rows.

Reproduce: `cd web/packages/whatif && node scripts/ai-refusal-sweep.ts --profile fixed|faithful [--swap] --seeds 1-50 --out <dir>`
