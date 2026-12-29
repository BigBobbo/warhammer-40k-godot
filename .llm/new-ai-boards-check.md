# New AI: do our three boards match the official layouts?

**Mostly. The objectives count and zones match, but the two centre objective areas differ on all three boards, and some terrain is 1–2" off.** The boards were not changed.

- Pairing: Take and Hold (Custodes) against Purge the Foe (Orks).
- Compared with the 11th edition event companion images on Wahapedia (`/wh40k11ed/img/maps/layouts/37…A`, `38…B`, `39…C`), by laying our polygons over them.
- Distances are read by eye from the overlay, so treat them as ±0.5".

| Official | Our file (`40k/terrain_layouts/`) | Zones in our game |
|---|---|---|
| Layout A | `take_and_hold_vs_purge_the_foe_3.json` | `hammer_anvil` |
| Layout B | `take_and_hold_vs_purge_the_foe_2.json` | `search_and_destroy` |
| Layout C | `take_and_hold_vs_purge_the_foe_1.json` | `sweeping_engagement` |

**Matches on all three:** 44"×60" board, both deployment zones, five objectives (2 home, 2 expansion, 1 centre pair), expansion areas within about 0.3".

**Differences**

| Board | What | Official | Ours |
|---|---|---|---|
| All | Centre pair | Two separate areas, rotated about 10–15°, with a 3–4" lane between them | Two square-on areas that touch, no lane |
| A | 6"×4" generator areas | x 9–13 and 31–35 | x 8–12 and 32–36 (about 1" off) |
| A | Corner ruins and catwalks | Rotated about 17° | Different angle, up to about 1.5" off |
| A, B | Small L-shaped wall in the home areas | | Different corner or direction |
| B | Two long wall lines | | About 2" off |
| B | Expansion ruins | | Mirrored |
| C | Home areas | y 5–16.5 | y 6–17.5 (about 1" off) |
| C | Medium ruins and long lines | | Rotated or shifted 1.5–2" |
| C | Territory line | Straight diagonal, about (25,0) to (19,60) | A step at y = 30 |

**Why it matters:** the missing centre lane is the big one. On the official boards a unit can stand between the two centre areas and be in neither. On ours it can't, so an AI trained here learns a slightly wrong middle of the board. Worth fixing before step 4 (training).
