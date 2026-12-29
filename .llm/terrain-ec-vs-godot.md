# Terrain layouts: the official Event Companion geometry vs Godot's (for the user's decision, D4)

C1, 2026-12-24. Parked for the user by the coordinator: Godot stays frozen and `40k/terrain_layouts` is unchanged.

## What differs

There are two sources for the 45 11e terrain layouts:

- **The web apps** (Combat Calc board, Terrain Setup): `@w40k/data/terrain-11e`, written by
  `server/tools/gen-calc-terrain.mjs`.
  - Every piece's polygon is re-measured from the official Event Companion v1.2 cards
    (`server/tools/data/terrain-11e-pdf-layouts.json`), and the objectives' hosts are set from them.
  - EC v1.4 (Dec 2026) replaced 26 layouts whole: new pieces, most on another deployment, some with 6 objectives
    (`server/tools/data/terrain-11e-v14-layouts.json`).
- **The game** (Godot `40k/terrain_layouts`, and the web engine, which loads the same data): the layouts as
  first authored, before those corrections.

So the calc board shows the official table, while the game, and the what-if started from the calc, play on Godot's.
The one-board work (S3/S4/S6) keeps the calc's official geometry and gives calc-started engine games the calc's
layout (decisions D1/D2). This note is only about the game itself.

**Update 2026-12-29:** new web games of Take and Hold vs Purge the Foe use the official Layouts A, B and C
(`new-ai-boards-check.md`). The other 42 layouts are still as described here.

## Numbers

Method: the engine's view of each layout (`@w40k/board/calc` `calcBoardView`, empty armies, the calc's deployment)
compared with the calc's terrain-11e. "Dev" is the largest distance from a calc vertex to the nearest vertex of the
same piece id, and from a calc objective to the nearest engine objective, in inches.

- Layouts: 45.
- A piece missing, or a vertex more than 0.5" off: 45 of 45 (every layout).
- Piece ids or counts differ: 31 (pieces re-cut or replaced, mostly the v1.4 layouts).
- An objective more than 0.05" off: 41.
- Objective count differs (6 in the calc, 5 in the game): 30.
- Even the closest layouts are 0.5–1.3" off on some vertex: the v1.2 re-measure moved most pieces.

| layout | calc deployment | pieces calc / game | calc ids missing in game | piece dev (") | objectives calc / game | objective dev (") |
|---|---|---|---|---|---|---|
| disruption_vs_disruption_1 | crucible_of_battle | 44 / 44 | 0 | 1.30 | 5 / 5 | 0.35 |
| disruption_vs_disruption_2 | tipping_point | 44 / 44 | 0 | 0.70 | 5 / 5 | 0.00 |
| disruption_vs_disruption_3 | sweeping_engagement | 44 / 44 | 2 | 0.52 | 5 / 5 | 0.00 |
| disruption_vs_priority_assets_1 | search_and_destroy | 44 / 44 | 40 | 49.24 | 6 / 5 | 6.49 |
| disruption_vs_priority_assets_2 | tipping_point | 44 / 44 | 40 | 31.19 | 6 / 5 | 7.62 |
| disruption_vs_priority_assets_3 | sweeping_engagement | 44 / 44 | 40 | 48.42 | 6 / 5 | 7.78 |
| disruption_vs_purge_the_foe_1 | search_and_destroy | 44 / 44 | 38 | 36.03 | 6 / 5 | 6.04 |
| disruption_vs_purge_the_foe_2 | tipping_point | 44 / 44 | 0 | 10.60 | 6 / 5 | 4.19 |
| disruption_vs_purge_the_foe_3 | sweeping_engagement | 44 / 40 | 4 | 3.84 | 6 / 5 | 5.28 |
| disruption_vs_reconnaissance_1 | tipping_point | 44 / 42 | 41 | 43.08 | 6 / 5 | 6.60 |
| disruption_vs_reconnaissance_2 | search_and_destroy | 44 / 44 | 43 | 18.29 | 6 / 5 | 9.08 |
| disruption_vs_reconnaissance_3 | sweeping_engagement | 44 / 44 | 40 | 33.15 | 6 / 5 | 6.57 |
| priority_assets_vs_priority_assets_1 | tipping_point | 44 / 44 | 41 | 28.79 | 5 / 5 | 12.21 |
| priority_assets_vs_priority_assets_2 | crucible_of_battle | 44 / 44 | 0 | 1.02 | 5 / 5 | 1.00 |
| priority_assets_vs_priority_assets_3 | sweeping_engagement | 44 / 44 | 42 | 38.93 | 5 / 5 | 12.21 |
| priority_assets_vs_reconnaissance_1 | crucible_of_battle | 44 / 44 | 0 | 4.17 | 5 / 5 | 0.17 |
| priority_assets_vs_reconnaissance_2 | tipping_point | 44 / 44 | 0 | 7.85 | 5 / 5 | 1.00 |
| priority_assets_vs_reconnaissance_3 | sweeping_engagement | 44 / 44 | 0 | 2.13 | 5 / 5 | 0.00 |
| purge_the_foe_vs_priority_assets_1 | hammer_anvil | 44 / 44 | 38 | 30.06 | 6 / 5 | 14.92 |
| purge_the_foe_vs_priority_assets_2 | search_and_destroy | 44 / 44 | 0 | 1.12 | 6 / 5 | 4.02 |
| purge_the_foe_vs_priority_assets_3 | dawn_of_war | 44 / 44 | 38 | 47.91 | 6 / 5 | 16.31 |
| purge_the_foe_vs_purge_the_foe_1 | search_and_destroy | 44 / 44 | 0 | 1.37 | 6 / 5 | 8.11 |
| purge_the_foe_vs_purge_the_foe_2 | tipping_point | 44 / 44 | 2 | 4.60 | 6 / 5 | 10.26 |
| purge_the_foe_vs_purge_the_foe_3 | sweeping_engagement | 44 / 44 | 41 | 24.59 | 6 / 5 | 5.77 |
| purge_the_foe_vs_reconnaissance_1 | hammer_anvil | 44 / 44 | 0 | 1.09 | 6 / 5 | 6.23 |
| purge_the_foe_vs_reconnaissance_2 | crucible_of_battle | 44 / 44 | 35 | 31.50 | 6 / 5 | 13.75 |
| purge_the_foe_vs_reconnaissance_3 | dawn_of_war | 44 / 44 | 44 | 0.00 | 6 / 5 | 13.33 |
| reconnaissance_vs_reconnaissance_1 | tipping_point | 44 / 44 | 36 | 48.94 | 6 / 5 | 11.10 |
| reconnaissance_vs_reconnaissance_2 | crucible_of_battle | 44 / 44 | 0 | 9.82 | 6 / 5 | 4.62 |
| reconnaissance_vs_reconnaissance_3 | sweeping_engagement | 44 / 44 | 44 | 0.00 | 6 / 5 | 11.10 |
| take_and_hold_mirror_1 | tipping_point | 44 / 44 | 0 | 21.27 | 5 / 5 | 1.00 |
| take_and_hold_mirror_2 | search_and_destroy | 44 / 44 | 43 | 3.47 | 5 / 5 | 15.80 |
| take_and_hold_mirror_3 | dawn_of_war | 44 / 44 | 43 | 29.35 | 5 / 5 | 14.50 |
| take_and_hold_vs_disruption_1 | hammer_anvil | 44 / 44 | 44 | 0.00 | 6 / 5 | 13.99 |
| take_and_hold_vs_disruption_2 | crucible_of_battle | 44 / 40 | 35 | 46.13 | 6 / 5 | 5.22 |
| take_and_hold_vs_disruption_3 | sweeping_engagement | 44 / 44 | 34 | 38.50 | 6 / 5 | 13.53 |
| take_and_hold_vs_priority_assets_1 | crucible_of_battle | 44 / 44 | 0 | 0.66 | 6 / 5 | 5.83 |
| take_and_hold_vs_priority_assets_2 | hammer_anvil | 44 / 40 | 4 | 13.32 | 6 / 5 | 6.14 |
| take_and_hold_vs_priority_assets_3 | dawn_of_war | 44 / 44 | 37 | 52.48 | 6 / 5 | 4.82 |
| take_and_hold_vs_purge_the_foe_1 | hammer_anvil | 44 / 44 | 39 | 29.44 | 6 / 5 | 13.19 |
| take_and_hold_vs_purge_the_foe_2 | search_and_destroy | 44 / 44 | 2 | 23.87 | 6 / 5 | 4.57 |
| take_and_hold_vs_purge_the_foe_3 | sweeping_engagement | 44 / 44 | 41 | 37.03 | 6 / 5 | 13.08 |
| take_and_hold_vs_reconnaissance_1 | tipping_point | 44 / 44 | 0 | 1.00 | 5 / 5 | 0.01 |
| take_and_hold_vs_reconnaissance_2 | search_and_destroy | 44 / 44 | 35 | 40.79 | 5 / 5 | 6.91 |
| take_and_hold_vs_reconnaissance_3 | dawn_of_war | 44 / 44 | 39 | 21.64 | 5 / 5 | 7.07 |

## If the user wants the game on the official geometry

- Data: regenerate `40k/terrain_layouts/*.json` (and the deployments the v1.4 layouts moved to) from the same
  sources as terrain-11e, then rebuild the engine's generated `terrain-layouts.json`.
- Cost: every Godot recording and golden that touches terrain (LoS, cover, objective control, placement, AI
  movement) changes. Every recorded game, the replay corpus, the segment survey and the bench baselines must be
  re-recorded from Godot, and the Godot-vs-web parity re-proved. It is a wave of its own, not a patch.
- Without it, the calc draws, and its games play, the official tables, while a game started in the game app plays
  Godot's.
