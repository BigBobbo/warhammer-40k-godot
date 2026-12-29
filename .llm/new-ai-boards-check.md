# Do the web game's three boards match the official layouts?

**Yes, since 2026-12-29.** New web games of Take and Hold against Purge the Foe are played on Layouts A, B and C of the Warhammer Event Companion v1.4 (Games Workshop, December 2026, pages 12 to 14).

| Official | Page | Zones | Board id in the web game |
|---|---|---|---|
| Layout A | 12 | Hammer and Anvil | `ec14_take_and_hold_vs_purge_the_foe_a` |
| Layout B | 13 | Search and Destroy | `ec14_take_and_hold_vs_purge_the_foe_b` |
| Layout C | 14 | Sweeping Engagement | `ec14_take_and_hold_vs_purge_the_foe_c` |

## Correction to the first check

The first version of this note was wrong on two points.

- It said the objective count matched at five. The cards show **six**: 2 home, 2 expansion and **2 central**. The game had one central objective covering both middle areas.
- It named the game's files from older pictures. The numbers do not line up with the letters: the old `_3` had Layout A's zones, `_1` had Layout C's.

## What changed

| What | Before | Now |
|---|---|---|
| Central objectives | One, on two touching areas | Two, one on each angled area, with the lane between them |
| Terrain areas | Up to 2" off, some the wrong way round | As the cards draw and dimension them (within about 0.2") |
| Ruin walls | Some in the wrong corner or the wrong shape | In the corner, direction and size of the art |
| Territories (Plunder, Beacon, Outflank) | Half the board, split straight across or down | The cards' dotted line: corner to corner on B, a slanted line on C |
| "One or more central objectives" | Knew of one | Either one scores, both score once |

## How it was measured

- Areas, zones, objectives and the smaller features: the v1.4 measurements the Combat Calc already uses (`@w40k/data/terrain-11e`), laid over the cards and checked by eye.
- Ruin walls: page 13 stores each wall as its own picture, so its positions are the document's own. Those pictures were matched against the flat pictures on pages 12 and 14. The same method finds page 13's walls to about 0.1".
- `web/tools/gen-official-boards.mjs` writes `web/packages/engine/src/data/terrain/official-boards.ts`. `web/packages/engine/test/official-boards.test.ts` checks it against facts read off the cards.

## Not changed

- **The other 42 layouts** still have the same kind of errors (`terrain-ec-vs-godot.md`).
- **The Godot game** and every game already started keep the old boards.
- **The Combat Calc and Terrain Setup** draw the same areas and objectives, but a few of their ruin walls are still standard kit shapes, some in the wrong corner.
