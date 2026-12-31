# General models: what they are shown, and how we prove it

**Status: approved by the user on 2026-12-31** (inputs, training lists, checks and order), with one change: the inputs have to be **very comprehensive** ("extensive amounts of inputs":
where a unit is on the board, but also its distance to other models, to its own units, and whether it is near an objective). The lists below were extended for that.
The aim (one general model per phase, any army) is the user's and is recorded in `new-ai-phase-models.md`.

## What changes

| | Now | Proposed |
|---|---|---|
| Units | 21 fixed slots, one per named unit (294 of 462 inputs) | One card per unit, the same card for every unit, any number of them |
| Sides | "Custodes" and "Orks" | "Me" and "the enemy" |
| Names | The model knows which unit it is by its slot | No unit, army or weapon names at all |
| Stays | One small network per phase; the position and one move in, one score out | The same |

## What the model is shown

Rule for everything below: if a player would look at it before deciding, it is an input. Distances are in inches, measured from the closest models (as the rules do) unless it says otherwise.
No unit, army or weapon names. Never anything hidden from the player whose turn it is.

### 1. A card for every unit

| Group | What is on it |
|---|---|
| Whose, where | Mine or the enemy's; on the table, in reserve, in a transport (and which card that is); attached characters |
| Place | Position on the board; how far its models are spread (width, depth); facing for vehicles; distance to each board edge, to my and the enemy's deployment zone, to the centre |
| Objectives | For **each** objective: distance, on it or not, the OC it has there, whether it can get there this turn (move, advance, charge); the nearest one, and who holds that |
| Own units | Distance to the nearest friend, to the nearest character and transport; how many friends within 3, 6, 9 and 12 inches; whether it stands alone |
| Enemy units | Distance to the nearest enemy, to the most dangerous one and to the best target; how many enemies within 3, 6, 9, 12, 18 and 24 inches |
| Terrain | In a terrain area (light, dense), wholly or partly; behind one; has cover; can be hidden and is hidden; how many enemies see it now, and could see it after they move; how many it sees |
| Health | Models and wounds left, now and at the start; wounds on the damaged model; below half strength; below starting strength |
| Body | Move, toughness, save, invulnerable save, Feel No Pain, leadership, OC now and at the start, points, base size |
| Kind | Infantry, mounted, beast, swarm, monster, vehicle, walker, aircraft, flies, character, battleline, transport (and room left), psyker, explosives, smoke |
| Core abilities | Deep Strike, Scouts, Infiltrators, Stealth, Lone Operative, Fights First, Deadly Demise, Leader, Firing Deck |
| Damage it does | Shooting near and far, and fighting, against six standard targets (light, heavy and elite infantry, monster, light and heavy vehicle); longest range |
| Damage it faces | What it stands to lose next turn to shooting and to fights, the worst single enemy, the chance to be destroyed |
| Right now | Battle-shocked, engaged and with how many, has moved, advanced, fallen back, shot, charged, fought, doing an action; may still shoot, charge, act |

### 2. A card for every weapon of a unit

Number carried, range, attacks, skill, strength, AP, damage, one shot only, and each weapon ability (assault, heavy, rapid fire, blast, melta, sustained hits, lethal hits, devastating wounds, twin-linked, torrent,
ignores cover, indirect, precision, lance, close-quarters, hazardous, anti-X). Read by a small network, added up per unit.

### 3. A card for every pair of units

For each unit with **every** other unit, friend and enemy, so nothing is lost in a "nearest" number:

- distance between the closest models and between the middles; how many models of each are within engagement, 3, 6, 9, 12, 18 and 24 inches of the other
- enemies: who sees whom, now and after a move; expected damage both ways (shooting, fighting); chance of a charge both ways; chance to destroy it; within 15 inches when hidden
- friends: coherent support (can both reach the same objective, does one block or screen the other, aura or leader range)

### 4. The board and the battle

- Every objective: place, home, expansion or central, who holds it, OC of both sides on it and able to reach it, held at the start of the turn
- Every terrain area as a card: place, size, light or dense, who is in it, on an objective or not
- Round, phase, whose turn, who goes first, turns left, points of both, Command Points, primary missions and progress, my secondary cards, the number of the enemy's, stratagems already used

### 5. The move itself

- Kind (stay, normal, advance, fall back, arrive, disembark), from, to, length, what it may still do afterwards (shoot, charge, act)
- **Every distance and pair number above for the moving unit, as it is now and as it would be after the move**: to each objective, each friend, each enemy, edges and terrain
- What it opens and closes: targets gained and lost, enemies that gain and lose sight of it, charges gained and risked, objectives gained and lost, friends it stops covering

## How any number of cards becomes one score

1. A small network reads every weapon card; the answers are added up on the unit's card.
2. A second one reads each unit's card with its pair cards, so each unit is read together with all the others around it.
3. The answers are added up, and the strongest kept, once for my units and once for the enemy's; terrain areas and objectives the same way. The size is the same for 3 units or 30.
4. With the battle and the move, that gives one score.

All of it is trained together, as one model with one weights file. The judge uses the same cards and has to be retrained too.

**Two things that come with many inputs, measured and reported:**
- *Time:* the pairs are the costly part. What does not depend on the move is worked out once per position.
- *Overlearning:* more inputs need more practice games. Whether each group helps on lists it never saw is tested by leaving groups out; one that hurts is reported, not silently dropped.

## Training lists

- Lists are drawn at random for every practice game: Custodes, Orks and Space Marines, different units and sizes. With Space Wolves (kept for the exam) these are the armies there are data files for today.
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

## Results

### Step 1: legal games with any list

- 746 fresh games between random lists (Custodes, Orks, Space Marines, Space Wolves; seeds 310,000 to 396,xxx), played to the end under the referee. 745 ended, 717 without a remark.
- What the 29 others came to:

| Found | Cause | Now |
|---|---|---|
| Heroic Intervention roll capped at 6 (19 games) | The referee did not know Selfless Service (Emissaries Imperatus: "if the result is greater than 6 (after modifiers), change it to 6") | Referee knows it |
| A unit walked through a lone leader | The AI, and the cards, took a leader whose unit was dead for "not on the table". The game also kept such a leader tied to the dead unit when it had not died to an attack | Both fixed (LEADER-LEFT-BEHIND) |
| A flyer fell back over an enemy | Planned as a flight, but Madcap Artillery had grounded it | AI asks the game first |
| Pile-in towards the wrong one of two enemies as close as each other (3) | Oval bases measure up to 0.15" off | Closer to either is fine, and the AI allows for the error |
| A Stompa list did not fit its zone (1, did not end) | Large units were put down by the size of one base, not of all of them | By the ground they cover; test `crowded.test.ts` |
| A Gorkanaut ended a move 1.92" from another (1) | Not traced: the same seed no longer does it since the AI allows for the error in oval bases | Clean on replay |
| Charge after an advance, Deep Strike, +3" range | Referee did not know Sally Forth, Tellyporta Boss, Super Runts | Referee knows them |

- Found later, in the judge's matches: a game that never ended. The game checked a move's coherency without the unit's leader and with the bases unturned, so it refused legal moves (and would have let a unit leave its leader behind). Fixed for new games (COHERENCY-LEADER-MOVE).
- Every seed that had a remark, other than the Heroic Intervention ones, was played again with today's code: clean.

### Step 2: the general judge (`weights/general-judge-1.json`)

Trained on 2,585 practice games (random lists, 30 moments a game). Exam: 435 games it never saw.

| Exam | General judge | Points only |
|---|---|---|
| Surprise at who won (lower is better) | **0.383** | 0.567 |
| Names the winner | **82%** | 67% |

On 256 of those games also against the hand-written judge, in the game's own code: hand-written 0.531, general **0.394**, half and half 0.423. The difference is largest in round 1 (0.743 against 0.501) and gone by round 5.

Matches (both seats of every game played, 2026-12-31; `mix:0.5` = half general judge, half hand-written):

| Lists | Version | Against | Games | Wins (95% range) | Points |
|---|---|---|---|---|---|
| Random, trained armies | half and half | hand-written judge | 186 | **61.6%** (56.5 to 66.7) | +8.7 |
| Random, trained armies | general alone | hand-written judge | 160 | 58.8% (52.5 to 64.7) | +5.2 |
| Unseen units and Space Wolves | half and half | hand-written judge | 110 | **61.4%** (55.0 to 67.7) | +8.3 |
| The two default lists | half and half, no nudges | the player version, with nudges | 296 | **22.3%** (18.2 to 26.4) | −15.7 |
| The two default lists | half and half, with the player version's nudges | the player version | 80 | 44.4% (37.5 to 51.2) | −0.9 |

- The player version stays the better one on the two default lists. Most of that is the nudges, made for exactly those two: with them the general judge is about level.
- Leaving out one group of cards at a time hardly changes the exam (0.414 to 0.419 against 0.415 with everything): the groups overlap, so no single one is decisive. More games do help (1,200 games: 0.449; 2,586: 0.423, one net).
- These matches were played before the fix for leaders left on their own; both sides had the same blind spot.
