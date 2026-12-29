# Do the web game's boards match the official layouts?

**Yes, all 45, since 2026-12-29.** New web games are played on Layouts A, B and C of the Warhammer Event Companion v1.4 (Games Workshop, December 2026, pages 9 to 53), for all fifteen mission pairings.

| Pages (A, B, C) | Pairing | Board ids `ec14_…_a`, `_b`, `_c` |
|---|---|---|
| 9–11 | Take and Hold mirror | `take_and_hold_vs_take_and_hold` |
| 12–14 | Take and Hold vs Purge the Foe | `take_and_hold_vs_purge_the_foe` |
| 15–17 | Take and Hold vs Disruption | `take_and_hold_vs_disruption` |
| 18–20 | Take and Hold vs Reconnaissance | `take_and_hold_vs_reconnaissance` |
| 21–23 | Take and Hold vs Priority Assets | `take_and_hold_vs_priority_assets` |
| 24–26 | Purge the Foe mirror | `purge_the_foe_vs_purge_the_foe` |
| 27–29 | Disruption vs Purge the Foe | `disruption_vs_purge_the_foe` |
| 30–32 | Purge the Foe vs Reconnaissance | `purge_the_foe_vs_reconnaissance` |
| 33–35 | Purge the Foe vs Priority Assets | `purge_the_foe_vs_priority_assets` |
| 36–38 | Disruption mirror | `disruption_vs_disruption` |
| 39–41 | Disruption vs Reconnaissance | `disruption_vs_reconnaissance` |
| 42–44 | Disruption vs Priority Assets | `disruption_vs_priority_assets` |
| 45–47 | Reconnaissance mirror | `reconnaissance_vs_reconnaissance` |
| 48–50 | Priority Assets vs Reconnaissance | `priority_assets_vs_reconnaissance` |
| 51–53 | Priority Assets mirror | `priority_assets_vs_priority_assets` |

## What changed

| What | Before | Now |
|---|---|---|
| Terrain areas | Up to 2" off on some boards, a different layout altogether on others | As the cards draw and dimension them |
| Deployment | Some pairings had another one | The card's |
| Central objectives | Always one | One, two or three, as the card marks them |
| Ruin walls | Some in the wrong corner or the wrong shape | In the corner, direction and size of the art |
| Joined areas | Guessed | Two bases are one area where the card has the open eye, separate where it has the crossed eye |
| Territories | Half the board, or the deployment zone | The card's dotted line |

## How it was measured

- **Areas, zones, objectives, smaller features:** the v1.4 measurements the Combat Calc uses (`@w40k/data/terrain-11e`), laid over each of the 45 cards and checked by eye.
- **Ruin walls:** 19 pages store each wall as its own picture, so those positions are the document's own. The other 26 are flat pictures, and the walls were found by matching the art. Tried on the 19 exact pages, the matching finds 299 of 304 walls, half of them within 0.06" and all within 0.4".
- **Joins:** the eye icons on every card (136 of them).
- `web/tools/gen-official-boards.mjs` writes `web/packages/engine/src/data/terrain/official-boards.ts`. `web/packages/engine/test/official-boards.test.ts` checks each board against facts read off its card.

## Judgement calls

- **Drawing against printed distance:** on pages 22, 24, 29, 41 and 46 they differ, by up to 1" (page 46 draws 16" and prints 15"). The printed distance is used, and the walls move with their base.
- **Tipping Point's territory line:** the same slant on every card, except pages 39 and 43, which draw it a little flatter. Those two boards follow their own card.

## Not changed

- **The Godot game** and every game already started keep the old boards.
- **The Combat Calc and Terrain Setup** draw the same bases and objectives, but their data still has three kinds of error: some ruin walls are standard kit shapes in the wrong corner, 18 joins are wrong, and the slanted pair in the middle of pages 10 and 19 is divided along the wrong diagonal.
