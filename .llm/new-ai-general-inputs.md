# General models: what they are shown, and how we prove it

**Status: proposal, 2026-12-31. Waiting for the user's approval. Nothing here is built.**
The aim (one general model per phase, any army) is the user's and is recorded in `new-ai-phase-models.md`.

## What changes

| | Now | Proposed |
|---|---|---|
| Units | 21 fixed slots, one per named unit (294 of 462 inputs) | One card per unit, the same card for every unit, any number of them |
| Sides | "Custodes" and "Orks" | "Me" and "the enemy" |
| Names | The model knows which unit it is by its slot | No unit, army or weapon names at all |
| Stays | One small network per phase; the position and one move in, one score out | The same |

## The unit card

| Group | What is on it |
|---|---|
| Whose, where | Mine or the enemy's; on the table, in reserve or in a transport; place on the board |
| Health | Models and wounds left, now and at the start |
| Body | Move, toughness, save, invulnerable save, Feel No Pain, OC, points |
| Kind | Infantry, mounted, beast or swarm, monster, vehicle, aircraft, flies, character, transport |
| Shooting | Longest range; expected damage against four standard targets (light infantry, heavy infantry, light vehicle, heavy vehicle), near and far |
| Fighting | Expected damage against the same four targets |
| Right now | Battle-shocked, engaged, has moved, has shot, can be hidden, what it stands to lose next turn, distance to the nearest objective |
| For this move | What it could do to the moving unit there; what the moving unit could do to it: shooting, charge, distance |

## How any number of cards becomes one score

1. The same small network reads every card.
2. Its answers are added up, and the strongest kept, once for my units and once for the enemy's. The result has the same size for 3 units or 30.
3. That goes with the card of the moving unit, the 92 inputs about the whole battle and the 76 about the move that are not tied to slots, into the network that gives the score.

All of it is trained together, as one model with one weights file. The judge uses the same cards and has to be retrained too.

## Training lists

- Lists are drawn at random for every practice game: Custodes, Orks, Space Marines and Space Wolves (the armies there are data files for today), different units and sizes.
- Kept out of training, for the exam: some units, some whole lists, and one whole army (Space Wolves).

## Checks

The four checks of the agreement stay. "Unseen positions" and "matches" are measured on three groups, each reported on its own:

| Group | Must |
|---|---|
| Mixed lists of the trained armies | Pass checks 2 and 3 |
| The two default lists | Not be clearly worse than the player version |
| Units and an army never seen in training | Work without errors; the strength is reported, not promised |

## A tuned version for one list

Start from the general model and train a little longer on that list only. Its own weights file. Used only for that list, and only if it beats the general one there (rule D36).

## Order

1. Full legal games with many different lists, no learning. Not tested so far; rule errors found on the way are fixed at the cause.
2. The cards, the general judge, and its match against the hand-written one. **Report.**
3. The general movement model and its checks. **Stop and report**, as agreed. Then the other phases, one at a time.

## Known limits

- Special rules are only seen as far as the calculator turns them into damage, saves or moves. A unit whose strength is an unusual ability will be misjudged at first.
- An army with no data in the web game cannot be played by any model.
- For the same amount of training it may be weaker on the two default lists than a model made only for them.
- The 66 inputs removed on 2026-12-30 are not part of this.
