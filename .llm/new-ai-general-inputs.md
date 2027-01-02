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

**Second version of the general judge** (`weights/general-judge-2.json`): 3,845 games, exam on 554 of them: surprise 0.379 against 0.566 for the points, names the winner 82% (points: 67%). Used below.

### Step 3: the general movement model (`weights/general-movement-1.json`)

**Status: failed for now.** Checks 1, 3 and 4 are passed, check 2 is not on mixed lists. More lessons are being made (same model, same inputs, same method).

- **"What's missing" check first:** 627 decisions, each move played out 2 to 4 times. The best random legal move comes to 1.2% *less* win chance than the best listed one (−1.8 to −0.5). The list of moves did not need fixing.
- **Trained on** 6,040 decisions (about 48,000 moves, random lists), another 1,168 to know when to stop. Every move played out to the end of the enemy's next turn.
- **How noisy that is:** only 17 to 27% of the differences in one play-out are real, the rest is dice. What a move is worth at the end of the own turn agrees with what it is worth after the enemy's turn only by half (correlation 0.55): the enemy's reply matters.

| Check | Result | |
|---|---|---|
| 1. Real model | Same move, other position: other score (`test/general-movement.test.ts`) | Passed |
| 2. Has learned | See the table below | **Not passed** on mixed lists |
| 3. Plays better | See the table below | Passed |
| 4. Legal | 42 of 42 full games between random lists clean under the referee; web tests, types, lint and build pass | Passed |

Check 2, how often it picks what the harder thinking picks, on games it never saw (four play-outs a move):

| Lists | Decisions | Model | Today's expert | Difference (95% range) | Picking blindly |
|---|---|---|---|---|---|
| Mixed | 154 | 29.2% | 29.2% | 0.0 (−5.4 to +5.4) | 19.6% |
| Mixed, one play-out a move, ten trainings that each leave a tenth of the games out | 7,598 | 32.6% | 33.0% | −0.4 (−1.4 to +0.6) | 25.9% |
| The two default lists (never in training) | 739 | 33.4% | 31.4% | +2.0 (−1.1 to +5.2) | 24.3% |
| Unseen units and Space Wolves | 219 | 32.0% | 28.3% | +3.7 (−0.6 to +7.9) | 19.9% |

So with no hand-written opinion among its inputs it is about level with today's expert, on armies it has seen and on those it has not. Settings (size, speed, damping) hardly matter.

Check 3, matches where the movement expert is the only difference, both seats of every game played, movement nudges off in the new version:

| Lists | Judge on both sides | Against | Games | Wins (95% range) | Points per game | |
|---|---|---|---|---|---|---|
| Mixed | the player version's | the version players have now | 254 | **56.5%** (52.4 to 60.6) | +3.9 (+2.0 to +5.7) | Better |
| Mixed | half general, half hand-written | the same without the model | 180 | **56.1%** (50.6 to 61.7) | +2.3 (+0.1 to +4.4) | Better |
| The two default lists | the player version's | the version players have now, with all its nudges | 284 | 48.8% (45.1 to 52.3) | +3.0 (+1.2 to +4.8) | Not clearly worse |
| Unseen units and Space Wolves | half general, half hand-written | the same without the model | 96 | 50.5% (42.7 to 58.9) | +2.5 (−0.4 to +5.6) | Can't tell |

- On the default lists the general model replaces the movement nudges that were learned for exactly those lists, and does not lose by it.
- "Today's expert" in check 2 is today's list and first impression, then the half general, half hand-written judge. On the default lists that is without the nudges, so there it is not quite the player version.
- Lessons and exam games were played by the engine from before COHERENCY-LEADER-MOVE, except the last exam games.
- Not switched on for players.
- Time per movement choice on the same positions (busy machine): player version 0.18 s, with the model 0.40 s; with the general judge 1.71 s without and 0.45 s with the model.

#### The trained judge's estimate as an input (approved by the user on 2026-12-31; under way)

- **What it is:** one more number for each move: the trained general judge's win chance with the unit standing there, less its win chance as things stand.
  The answer starts as half of that number, and the network learns when to depart from it. Weights name the judge they were trained with; another judge is refused.
- **So far**, mixed lists, ten trainings that each leave a tenth of the games out, 9,003 decisions, same choice as the harder thinking:

| | Same choice | Against today's expert (95% range) |
|---|---|---|
| Today's expert | 33.1% | |
| The trained judge alone | 31.4% | −1.7 |
| Model without the estimate | 32.3% | −0.8 (−1.8 to +0.3) |
| Model with the estimate | 32.9% | −0.2 (−1.1 to +0.7) |

- With the estimate against without: +0.6 (−0.3 to +1.4). Not shown to help by itself.
- **More lessons do help now:** all of them (about 7,500 in each training) against the first 3,500: +1.1 (+0.4 to +1.9). So another round is being made.
- More nets (8 for 3) or slower learning of the parts taken from the judge: no difference.
- **Cost:** a movement choice takes about four times as long as with the first model (1.6 s against 0.4 s on average, busy machine): the judge reads about 40 new cards for each move.

**The final version** (`weights/general-movement-2.json`): trained on 14,905 decisions (12,368 to learn from, the rest to know when to stop).

- Twice the lessons again (about 12,000 in each training) gave +0.1 (−0.5 to +0.8): that has levelled off. Over all 14,905 decisions, ten trainings: model 33.1%, today's expert 33.2% (−0.2, −0.9 to +0.6).
- Tried and dropped, both worse on the same games: every decision counting equally, and learning the pick itself as well as how much better each move was.
- Dice noise is not the limit: even with one play-out a move, a perfect chooser would match the harder thinking far more often than either does. Neither the network nor today's expert comes close.

##### Result (2026-12-31): failed, on check 2. Check 3 passed on both groups

| Check | Result | |
|---|---|---|
| 1. Real model | Same move, other position: other score (`test/general-movement.test.ts`, both versions) | Passed |
| 2. Has learned | See below | **Not passed** |
| 3. Plays better | See below | Passed |
| 4. Legal | 42 full games between random lists, all clean under the referee; new-AI tests 131, web unit tests 756, types, lint and build pass. The browser tests were not run again: the player's AI does not use the model | Passed |

Check 2, on games made after the model was fixed or never used for training. "First" is `general-movement-1.json`, without the estimate:

| Lists | Decisions | With the estimate | Today's expert | Difference (95% range) | First |
|---|---|---|---|---|---|
| Mixed, one play-out a move | 6,705 | 32.4% | 32.7% | −0.3 (−1.4 to +0.8) | 33.3% |
| Mixed, four play-outs | 744 | 29.8% | 28.5% | +1.3 (−1.0 to +3.7) | 30.2% |
| The two default lists, four | 739 | 30.0% | 31.4% | −1.4 (−3.9 to +1.2) | 33.4% |
| Unseen units and Space Wolves, four | 219 | 29.2% | 28.3% | +0.9 (−3.6 to +5.5) | 32.0% |

- On the 6,705 decisions the version with the estimate is 0.9 behind the first (−1.7 to −0.1), although it had twice the lessons. In the trials with ten trainings it was 0.6 ahead (−0.3 to +1.4). Together: no gain to speak of.
- The first version is not clearly ahead of today's expert on them either: +0.6 (−0.5 to +1.7).

Check 3, movement expert the only difference, movement nudges off in the new version:

| Lists | Judge on both sides | Against | Games | Wins (95% range) | Points per game | |
|---|---|---|---|---|---|---|
| Mixed | the player version's | the version players have now | 366 | **56.8%** (53.6 to 60.2) | +5.9 (+4.2 to +7.7) | Better |
| The two default lists | the player version's | the version players have now, with all its nudges | 408 | **54.5%** (51.6 to 57.5) | +4.0 (+2.6 to +5.4) | Better |
| Unseen units and Space Wolves | half general, half hand-written | the same without the model | 120 | 50.4% (45.0 to 55.8) | +1.3 (−1.4 to +4.0) | Can't tell |

- The first version, without the estimate: mixed lists 56.5% (254 games), default lists 48.8% (45.1 to 52.3, 284 games). So on the default lists the new version did
  better, by 5.7 points (about +1 to +10); on mixed lists the two are the same. Other games, not played against each other.
- A few games per helper were still running when its time was up and are not counted.

- The harder thinking ends each play-out with a judge that is half hand-written, and so is the judge of today's expert. That probably favours today's expert in check 2; not measured.

#### Third round on check 2 (asked for by the user on 2026-12-31: "keep going until all four checks are done"; finished: all four checks passed)

Same method, input and lessons; only the training setup and the amount of training may change.

**Rules of the last exam, written down before it was played:**

- The exam is every finished game of the helpers' jobs `mv4-*` (mixed lists, one play-out a move, about 20,000 decisions). It is only read once one candidate is fixed.
- One candidate, chosen on the 21,610 older mixed-list decisions with ten trainings that each leave a tenth of the games out. One look at the exam.
- Check 2 is passed if the 95% range of "same choice as the harder thinking" against today's expert is above 0 on mixed lists. The default lists and the unseen units are reported from the older exam games.
- A new candidate also has to take checks 1, 3 and 4 again.
- Changed on 2026-12-31, 15:00 UTC, before any exam game was read: helpers 1 to 6 play two more jobs each (`mv4-*c`, `mv4-*d`), about 32,000 decisions in all. In the
  trials the best candidates are only about 0.6 points ahead, and 20,000 decisions can only just show that. The size is final; nothing is added after the look.
- The official number is taken as in all earlier reports, with the model seeing the places as listed. The number at the exact places is reported beside it.

Known before it: the first model on all 14,402 decisions it never saw: 33.8% against 33.1%, +0.65 (−0.08 to +1.39). The second on 6,705: 32.4% against 32.7%.

Trials on the 21,610 older decisions (each setting: ten trainings; today's expert 33.1%):

| Setting | Same choice | Against today's expert (95% range) |
|---|---|---|
| One net, any of twelve settings (speed, batch, damping, weighing, with or without the estimate) | 32.6 to 33.3% | −0.5 to +0.3 |
| Two nets, both with the estimate | 32.9% | −0.2 (−0.8 to +0.4) |
| Four nets without the estimate, averaged | 33.7% | +0.6 (0.0 to +1.2) |
| Six nets, half of them with the estimate | 33.7% | +0.65 (0.0 to +1.3) |

- The estimate makes no difference with this many lessons. More lessons (21,610 for 14,905) hardly do either. Averaging nets that were trained differently does.
- These numbers flatter a little: the best of many mixes was picked on the same decisions.

**The candidate (fixed 2026-12-31, 15:25 UTC, before any exam game was read):** `weights/general-movement-3.json`: nine nets averaged, all without the estimate, trained on the 21,610
decisions, each with another setting, start and tenth of the games to know when to stop. In the trials 33.8% against 33.1%, +0.7 (+0.1 to +1.4).
What its picks are worth in win chance was not higher than today's expert's: 0.0121 against 0.0125 (−0.0016 to +0.0008).
Settings: `--lr 1e-3`; `--batch 256`; `--seed 1`; `--seed 2`; `--even 0.5`; `--own 3`; `--batch 256 --seed 2`; `--batch 512`; `--batch 256 --lr 2e-3`, joined by `training/join.py`.
A game against the player version with it takes 124 s, with the first model 87 s (one game each, same lists and dice). Game and training compute the same scores (at most 0.004 apart over 888 moves).

**Its matches (check 3), also fixed before they are played:** every finished game of the jobs `gm3-*`, once all of them are in; rule D36. Mixed and default lists against the version players have now;
unseen units with the half general, half hand-written judge on both sides, with and without the model.

**Result (2026-12-31, one look at the exam, after all games and matches were in): all four checks passed.** `weights/general-movement-3.json` is still not used by the player's AI.

Check 2, same choice as the harder thinking, against today's expert with its nudges (on the default lists: without them):

| Group | Decisions (games) | Model | Today | Difference (95% range) |
|---|---|---|---|---|
| Mixed lists, new exam games (**decides**) | 28,367 (508) | 34.4% | 33.7% | **+0.7 (+0.15 to +1.25)** |
| Mixed lists, four play-outs a move (older games) | 744 (23) | 30.2% | 28.5% | +1.7 (−0.7 to +4.2) |
| The two default lists (older games) | 739 (30) | 32.3% | 31.4% | +0.9 (−1.8 to +3.7) |
| Units it never saw (older games) | 219 (10) | 32.9% | 28.3% | +4.6 (+0.2 to +8.9) |

- At the places where models really end, mixed lists: 35.1% against 33.7%, +1.4 (+0.9 to +2.0). Any-move chance: 26.3%.
- What its picks are worth in win chance on mixed lists: 0.0120 against 0.0112, +0.0009 (−0.0001 to +0.0018): a small lead, not certain.
- None of the 571 exam games was in the training games.

Check 3, matches in which the movement expert is the only difference:

| Group | Against | Games | Wins (95% range) | Points a game |
|---|---|---|---|---|
| Mixed lists | the version players have now | 854 | **57.8% (55.5 to 60.1)** | +6.4 (+5.2 to +7.5) |
| The two default lists | the version players have now | 532 | 51.6% (49.2 to 54.0) | **+2.2 (+1.0 to +3.5)** |
| Units it never saw | the same AI without the model | 146 | 56.2% (49.7 to 62.7) | **+4.0 (+1.4 to +6.6)** |

Default lists and unseen units pass by the points half of D36, not by wins alone. On the default lists it wins by less than version 2 did (54.5%); the ranges overlap.
One of the 854 games (seed 9564005) stopped in round 3 and was counted as it stood; without that pair it is 57.9% (55.6 to 60.2), +6.4 points.

Check 4: 42 full games under the referee, 41 clean. The other, and the match game that stopped, were two bugs of the game itself, not of the model: a healed model set up inside a wall
(RULE-MOVE-END) and Wind-Swift Evasion in the other player's turn (the room waited on the wrong player). Both are fixed with tests, both games were played again to the end, and 11 more games
of new seeds were clean.

### The movement model in the web game (approved by the user on 2026-12-31)

- **The quick version** gets it: that is the version check 3 was played with (`test/player-version.test.ts`: step for step the same play).
- **The version that thinks ahead** was not part of check 3. It gets the model only if it also wins there. Match fixed before it is played: the player's thinking version
  (`think:4x6`) with the model against the same without it, all finished games of the jobs `deep-*`, rule D36 on mixed lists, and not clearly worse on the default lists.
  **Result (2027-01-01):** mixed lists, 80 games: 56.9% wins (48.1 to 65.6), +6.0 points a game (+2.5 to +9.2): passed. Default lists, 50 games: 48.0% (40.0 to 56.0), 0.0 points (−4.9 to +5.2): not clearly
  worse. So it is on there too (1.248.1). Few games, because one takes 20 minutes on mixed lists; the slowest that were still running at the end are not in the count.

**In the browser (2026-12-31, Chromium, same game settings, both versions at the same time):** a movement step takes 0.48 s with the model and 0.49 s without (the usual one); the slowest tenth 1.6 s
against 1.2 s; the longest 2.2 s against 1.9 s. The AI's file grows from 6.4 to 8.4 MB. Fast enough, so it is on in the quick version.

**A freeze found on the way, fixed:** when units of both players ended a turn out of coherency (03.03), the room asked only the active player, and a game with a new-AI seat stood still. It has nothing to do
with the model. The test games had a workaround of their own (`one-device.ts`) that hid it; that is gone, and the room now asks each player about their own units (`seats.apart`).

## The setup model (deployment) (started 2026-12-31, approved by the user the same day)

Written down before any result.

| | |
|---|---|
| What it scores | One unit at one place in the deployment zone, for every unit still to go down |
| Input | The same cards as the movement model: the position, the unit before and after, the card of the move (kind: "arrive"). **No new inputs.** |
| Output | One score |
| Use | Code lists every unit at every place of a 2" grid, plus guides. The model scores all of them. For the best few, the rest of the army is filled in by the hand-written layouts, and the judge picks |
| Learns from | Deployments played out to the end of both players' first turns, so an enemy that moves and then shoots is part of the lesson |
| Weights | Its own file, `general-setup-1.json` |

- **Not covered:** the secret choices before deployment (reserves, transports, who leads what, the Warlord), choosing who deploys first, and Scout moves stay with the hand-written expert.
  The agreement names "deployment"; the report must say this.
- **Left out on purpose:** the cards show the danger from enemy units that are already on the table. Where a unit that is still to be deployed could go is not on them. That would be a new
  input, so it needs the user's approval first. Only a guide looks at it (guides may only suggest).
- **"Today's expert"** in check 2 is the deployment it really picks, with its nudges, out of its own list.
- **Teacher:** `scripts/moves.ts --setup`. The practice game stops when the battle begins. Judge at the end of a play-out: the same as for movement (`mix:0.5:weights/general-judge-2.json`).
- **"What's missing" check first:** 4 of today's best, 4 guides, 8 random legal places, 4 throws each; compared as for movement (chosen on half of the throws, measured on the other half).
  The list is fixed first if the best random place beats the best listed one (95% range above 0).

**"What's missing" result (2027-01-01, 00:00 UTC):** 376 deployments from 191 games. The best random place is worth 0.9% win chance *less* than the best listed one (−2.0 to +0.3). By the rule above the
list is not fixed. Random was better by more than 2% in 35% and worse by more than 2% in 43%; most of both is dice. Guides are no better than the average listed place (+0.2%, −0.2 to +0.5).
**How noisy the teacher is:** one play-out is off by 11%; the places of one decision really differ by about 4% (a rough number). Movement: 9.4% and 3.8%. Today's pick is worth +1.0% (±0.6) over the average place.

**Lessons and exam, fixed before they are played:**

- Lessons: jobs `st-*` (helpers 1 to 6), mixed lists, `--mix=3,2,2,2 --dice=1 --share=0.4`. About 12,000 deployments (first planned: 20,000; made smaller before any was played: a helper does about 6 a minute).
- 2027-01-01, 01:42 UTC, before any exam game was read: six more helpers (11 to 16) play lessons too (`st-11` to `st-16`), then exam games. The exam may become larger than planned; its final size is written down before the look.
- 01:50 UTC: everything that does not wait for something else runs at the same time, on 24 helpers: lessons (1 to 6, 11 to 16), exam games (7 to 10, 17 to 22; nobody looks at them) and trial trainings (23, 24; `training/trials.sh`, lessons only).
- Exam, never trained on: jobs `sx-*` of mixed lists (about 12,000 deployments, same settings), and smaller ones of the default lists (`sd-*`) and the unseen units (`su-exam-*`).
- First trial on 4,494 lessons (02:00 UTC), ten trainings that each leave a tenth of the games out: same choice as the harder thinking 14.6%, the deployment today's expert really makes 12.2% (+2.5, +1.1 to +3.8),
  the judge alone on the same places, guides included, 14.0%. So a part of the lead comes from comparing more places, not from the model; the report says how much.
- How many places go to the judge (2, 6 or 15) is chosen in trial matches with a trial model (`weights/general-setup-0.json`, jobs `kp*`, the same seeds for all three). They do not count for check 3.
- One candidate, chosen on the lessons only by leaving games out. One look at the exam, once all its games are in.
- Check 2 is passed if the 95% range of "same choice as the harder thinking" against the deployment today's expert really makes is above 0 on mixed lists.
- Check 3: the version players have now (since 1.248.0 that includes the movement model) with the setup model against the same without it, setup nudges off; rule D36 on mixed lists, not clearly worse on the
  default lists. The number of deployments that go to the judge is set on other games before that.

- 2027-01-01, 03:10 UTC, found in the trial matches: seed 12004003 never got past deployment. Today's version gets stuck there too: its first big models left no room for a 150 mm base, and the rules know no way
  out for a unit that can't be set up. Fixed in the deployment code for both versions (1.248.3): plans that leave a bulky unit out are dropped, and if all do, the zone is packed from a corner.
  `scripts/crowded.ts` sets up only crowded armies, to look for more. Trial matches before this have one such seed.
- 02:10 UTC: the networks now run side by side (1.248.2): movement about 2.7 times as fast, setup 1.7 times, same moves.

- 03:15 UTC: a second round of lessons on 16 helpers (`st-1b` to `st-4b`, `st-11b` to `st-22b`, seeds 10NN0500) when their present jobs are done, so that there is one strong try instead of an early weak one.
  The candidate is trained at about 05:45 UTC on every lesson that is in by then; the exam is every `sx-*`, `sd-*` and `su-exam-*` game that is in at that moment.

- 03:45 UTC, second trial on 8,340 lessons, leaving games out: same choice 15.3 to 15.4%, today 12.5% (+2.9, +1.9 to +3.9); win chance above today's choice +0.56% (+0.23 to +0.89). Trial matches with the first
  trial model at keep 6, whole games: 450 games, about 48.5% wins, so nothing to see yet. Whole games are too noisy to choose settings with, so the number kept (2, 6, 15 or 40) is chosen with
  `scripts/match.ts --rounds=1` (the judge says who is ahead after round 1; jobs `kr*`, helpers 1 to 4, same seeds), with nine nets trained on the 8,340 (`general-setup-0.json`). Check 3 stays whole games.

- 04:45 UTC: a sweep of 1,660 crowded armies still found 4 that got stuck (pairs of big models, long ovals counted as circles). Fixed again (1.248.4): when no rough plan has room for all bulky units, the zone is
  packed with the real placement tool, and plans that fit are remembered for the next unit.
- Which judge rates the few places does not matter: the player's and the general judge, with four fill-ins of the rest each, have the same correlation with the play-outs (0.135 and 0.138 on 628 deployments; the
  same fill-ins for every place 0.13 to 0.14). Quick matches so far (win chance after round 1): keep 1 47.8%, 2 50.7%, 6 52.2%, 15 50.4%, 40 48.1%, each about ±2.
- Training settings (11,650 lessons, nine settings): +2.3 to +3.1 over today in same choice; no clear differences.

- 04:47 UTC, before any exam result was read: helpers 8, 9 and 10 play lessons (`st-8b`, `st-9b`, `st-10b`) instead of their last exam jobs. More quick matches: keep 1 53.0% (±1.8), 2 50.9% (±1.1), 6 51.3% (±1.2),
  15 49.4% (±1.4), 40 47.8% (±1.3): the more the judge may choose, the worse; the gain comes from the model.

- 04:50 UTC: a third round of lessons (`st-*c`, `st-5d`, `st-6d`); the candidate is trained at about 07:00 UTC instead of 05:45, on every lesson in by then.

- 05:00 UTC, final quick matches with the trial model: keep 1 51.2% (50.0 to 52.4), 2 50.7% (49.8 to 51.6), 6 50.9% (49.8 to 51.9), 15 49.4% (48.0 to 50.8), 40 47.6% (46.6 to 48.6).
- 05:16 UTC, **taken back, never used**: for about 15 minutes the plan and `moves.ts` had lessons that also try three places the model itself likes best (`--favourites`). That may change what the model learns from,
  which needs the user's approval first. Only a two-game trial was run with it, outside the lessons; no helper played it and no model was trained on it. The third round uses the agreed lessons, unchanged.
  **Option for the user:** the model picks out of some 600 places while its lessons try about ten, so nothing tells it when a favourite of its own is a mistake; lessons with its own favourites would.
- Averaging nine differently trained nets, 15,295 left-out lesson decisions: same choice 15.7% (+2.7 over today, 1.9 to 3.5; single nets +2.2 to +2.8); the judge alone on the same places 14.4%. So the candidate is nine nets averaged.

- 05:20 UTC: helper 23 finished keep 1: 51.1% (50.1 to 52.1, 996 games); all: keep 1 51.1%, 2 50.7%, 6 50.9%, 15 49.2%, 40 47.6%. Trial model 3 (nine nets, 20,074 lessons) now plays quick matches with keep 1 and
  keep 2 on the same fresh seeds (`ks1`, `ks2`, from 12300000). **Rule, fixed before any of them is in:** the candidate uses the keep with the higher win chance after round 1 there.
  The expected gain is about 1%, so check 3 needs about 4,000 pairs of whole games.

- 06:40 UTC, quick matches of trial model 3: keep 1 (1,196 games) win chance after round 1 52.5% (51.7 to 53.4), leading in 54.6%; keep 2 (840 games) 52.9% (51.9 to 53.8), leading in 54.1%. By the rule above the
  candidate uses **keep 2**. Trial model 2, with 8,340 lessons instead of 20,074, had 50.7% and 50.3%: more lessons helped.
- The second sweep of crowded armies (1.248.4): 1,772 set up, none stuck.

**The candidate (fixed 2027-01-01, 07:30 UTC, before any exam game was read):** `weights/general-setup-1.json`: nine nets averaged, agreed inputs, no judge's estimate, trained on 38,880 deployments from 5,314 games
(every `st-*` job in by 07:06), each net with another setting, start and tenth of the games to know when to stop. **Keep 2.** Trial model 3 had 20,074 of the same lessons.
Settings: `--slower 1` with in turn: nothing more; `--lr 3e-4`; `--batch 256`; `--own 1`; `--pick 0.5`; `--decay 0.3`; `--batch 256 --lr 2e-3`; (`--batch 256` alone, without `--slower 1`); `--even 0.5`.

**Its exam (check 2):** `sx-*` mixed lists 11,501 deployments from 1,579 games (**decides**: the 95% range of "same choice as the harder thinking" against today's expert must be above 0); `sd-*` default lists 1,396 (257);
`su-exam-*` units it never saw 660 (79). None of these games is in the lessons. One look.

**Its matches (check 3):** every finished game of these jobs, whole games, once **all** are in, no look before; rule D36. Two rounds of 105 and 100 minutes, fixed now.
Mixed lists `gs1-*` and `gs1b-*` (helpers 1 to 16) and default lists `gs1d-*`, `gs1db-*` (17 to 20): the version players have now with the model and keep 2, its setup nudges off, against that version.
Unseen units `gs1u-*`, `gs1ub-*` (21 to 23): half the general, half the hand-written judge with the movement model on both sides, with and without the setup model. Seeds from 15,000,000 + helper x 20,000.

**Check 4** with the candidate: all test suites, full games with referee, the web game in the browser.

**Check 2, the one look at the exam (07:40 UTC): passed.** Same choice as the harder thinking, against the deployment today's expert really makes (any move: 11.5%):

| Group | Deployments (games) | Model | Judge alone on the same places | Today | Model against today (95% range) | Win chance of its pick against today's |
|---|---|---|---|---|---|---|
| Mixed lists (**decides**) | 11,501 (1,579) | 15.7% | 14.5% | 12.8% | **+2.8 (+2.0 to +3.7)** | +0.6% (+0.4 to +0.9) |
| Default lists | 1,396 (257) | 17.3% | 15.5% | 14.1% | +3.2 (+0.7 to +5.6) | +1.0% (+0.1 to +2.0) |
| Units it never saw | 660 (79) | 14.2% | 13.9% | 11.8% | +2.4 (-1.8 to +6.6) | -0.4% (-1.7 to +0.9): not shown |

More than half of the lead on mixed lists is there without the model too, because the judge compares more places than today's expert does; the model adds about 1.2 points to that.

**Checks 1 and 4 with the candidate (08:30 UTC): passed.** New-AI tests 137 of 137 (check 1 among them), web tests 756 of 756, build, typecheck, lint; the other packages' 7,227 tests passed on 1.248.4, before the
weights were added. Crowded armies with the model: 617 set up, none stuck. In the real web game, with the setup model switched on in a local build only: full games on boards A, B and C, two with mixed lists and one
thinking ahead, and turns against a person from either seat; every action taken, no page errors. **The player's AI does not use the model yet**: that is the user's decision.

**Check 3 (11:18 UTC, one look, after all 23 helpers had handed in both rounds): passed.** The setup expert is the only difference.

| Group | Against | Games | Wins (95% range) | Points a game |
|---|---|---|---|---|
| Mixed lists (**decides**) | the version players have now | 13,190 | **53.8% (53.2 to 54.4)** | +3.4 (+3.2 to +3.7) |
| The two default lists | the version players have now | 6,912 | 52.2% (51.6 to 52.9) | +3.1 (+2.7 to +3.5) |
| Units it never saw | the same AI without the model | 1,704 | 54.6% (52.9 to 56.4) | +2.3 (+1.6 to +3.1) |

Two games with unseen units stopped early (seed 15460015 in round 5, in the fight phase; seed 15436012 in round 3, in the movement phase) and count as they stood; without those pairs 54.5% (52.8 to 56.3).
Helpers 5 and 9 had a container restart at the end of their first round: helper 9 lost the last 15 minutes, helper 5 played the next pair of seeds of each process instead. No seed counts twice.

Why the two games stopped (replayed; neither is a deployment fault; **not fixed yet**): (1) 15436012: the Aquilon Terminators had already arrived from reserves in round 2, used their once-a-battle teleport in round 3
and then must arrive again that phase; the AI's movement expert offers no place for them, though its own placement tool finds over 100, and the game does not let the phase end without it. Likely the flag left from
the first arrival; not proven. (2) 15460015: the game still asks player 2 to fight with a Stormraven that the last attack destroyed, while only player 1 has units left that may fight, so it waits for ever. That one is in the
web engine, not in the AI.

**Result of the setup model: all four checks passed on the first counted try. Status: done.** It covers deployment only: not reserves, transports, leaders, the Warlord, who deploys first or Scout moves.

**Switched on in the game (2027-01-01, approved by the user: "Yes, switch it on, fix both faults, then start charge"), 1.249.0.** Both versions of the new AI deploy with the model, keep 2, setup nudges off. The version that
thinks ahead gets a match of its own (`gs1a-*`: with thinking ahead on both sides, with and without the setup model, mixed lists); if it turns out clearly worse, the model goes out of that version again.
**Result of that match (2027-01-01, 15:02 UTC):** 300 games of mixed lists, 55.7% wins (51.8 to 59.5), +4.5 points a game (+2.4 to +6.6). Passed by rule D36, so the model stays in the thinking version too. Games that were not finished about 10 minutes
after each helper's time limit are not counted (the cut was not the same to the minute on every helper, 10 to 26 minutes); nobody had read the results before the last file was in.
Both stuck games fixed: (1) the AI tried only its three best places for a unit that must arrive, none had room; now it goes down the whole list (`must-arrive.test.ts`). (2) The room kept a fight selection open whose only
unit had died in the same step; now it closes (`net/src/decisions.ts`, `fight-selection-dead-pick.test.ts`).
The first version of (2), in the commit of 1.249.0, did not work: it read an older question, and its test had put the right one in its place. The next commit fixed it. Both matches (seeds 15436012 and 15460015) were played again with
`match.ts` and end. Two helpers looked for more stops with unseen units (`stop-17`, `stop-18`): 488 games, none.

**If a check fails** (the user, 2027-01-01: "keep going until the setup model passes all four checks"; written down before any result): another try with more lessons, another size or other settings, as the
agreement allows. Every try gets exam games and matches nobody has looked at, the old ones may then be learned from, and **every** try is reported, so that passing is not a matter of guessing often.
What the model sees and learns from stays as agreed; if that turns out to be the limit, it is reported with the numbers and waits for the user.


## The charge model (started 2027-01-01, approved by the user the same day)

Written down before any result.

| | |
|---|---|
| What it scores | One unit and one thing it can do: before the roll "declares a charge" or "doesn't"; after the roll every way to end the charge move, or no charge |
| Input | The same cards as the movement and setup models: the position, the unit before and after, the card of the move. **No new inputs:** on the card of the move a charge is the kind "normal", not charging is "stay"; before the roll the unit stays where it is and "may charge" is on |
| Output | One score |
| Use | Code lists the units that may declare and the ways to end the move. The model scores all of them, the best few go to the judge, the judge picks |
| Learns from | Charge decisions played out to the end of the enemy's next turn, same teacher and same judge at the end as for movement |
| Weights | Its own file, `general-charge-1.json` |

- **Not covered:** the questions around a charge (Command Re-roll, Heroic Intervention, Tank Shock) stay with the hand-written expert. The report must say this.
- **The judge's estimate stays out of the input** (the user allowed that for movement only).
- **"Today's expert"** in check 2 is the charge expert with its nudges, out of its own list.
- **"What's missing" check first:** random legal ends of the charge move, also round corners (the list only knows straight lines), against the best listed one; 4 throws each, chosen on half, measured on the other half.
  The list is fixed first if the best random one beats the best listed one (95% range above 0). Same rule as for setup. "Declare or not" has two answers only, so nothing can be missing there.
- **Check 3** is played against the player version of 1.249.0 (setup and movement models on), with the charge nudges off in the new version.
- Seeds from 17,000,000.

**Lessons and exam for charge, fixed before they are played (2027-01-01, 13:30 UTC):**

- Lessons: jobs `cl-*`, mixed lists, `--mix=3,0,3,2 --dice=1 --share=0.5`: every charge that is rolled, and half of the "declare or not" questions. Aim: 30,000 decisions or more.
- They may start before the "what's missing" check is in: each holds random legal ends of its own, so they stay right whatever the list becomes. Nothing is trained before that check is read.
- Exam, never trained on and not looked at before the candidate is fixed in writing: `cx-*` mixed lists (aim 10,000 decisions), `cd-*` default lists, `cu-*` unseen units. Same settings.
- Settings (size, learning rate, how many ends go to the judge, whether the model alone says who declares) are chosen on the lessons and in trial matches only (`ck-*`, `--rounds=1` allowed there, never for check 3).
- Check 3: `cm-*` mixed, `cmd-*` default, `cmu-*` unseen lists, whole games, all finished games counted, read once all are in. Aim 13,000 mixed games, as for setup, because step 1 measured only a small room for charge (+2.4 points, 51.9% wins).
- Retry rule as for setup: if a check fails, more lessons or other sizes, with exam games and matches nobody has looked at; every try is reported.

**"What's missing" result for charge (2027-01-01, 15:05 UTC):** 359 charge moves from 52 games. The best random end is worth 0.5% win chance *less* than the best listed one (−1.2 to +0.2). By the rule above the list is not changed.
Random was better by more than 2% in 20% and worse by more than 2% in 20%. Today's first picks are worth +0.55% over the average way to end (+0.15 to +0.96), not charging −1.3% (−2.1 to −0.5).

**Fixed at 15:08 UTC, before any exam game was read:** in the first 685 "declare or not" lessons 75% came out exactly the same either way: the roll failed, or the unit stayed put after it. Declaring costs nothing (11.02).
- Questions whose answers all came to the same are left out of training and of the exam, for the model and for today's expert alike. The exam is also reported apart for "declare or not" and for the end of the move.
- From the second round of lessons on (`cl-*b`, `cl-*c`), every unit that can declares in the lesson games (`--all`) and only one in ten "declare or not" questions is asked: more lessons about where to end. The exam games stay as they were planned.
- Second round (29 helpers, the most that can run at once; 30 to 40 were refused, so `cl-30b` to `cl-40b` do not exist): `cl-<n>b` on helpers 1 to 24 (helper 23: `cl-23c`; its `cl-23b` was still without `--all`), 100 minutes each, seeds 17,760,000 + 20,000 per helper. Sixteen more helpers (25 to 40) join this round at 15:40 UTC, `cl-25b` to `cl-40b`, seeds 18,240,000 + 20,000 x (helper - 25). Matches for the charge model use seeds from 19,000,000.
- **Exam, 16:55 UTC, nobody has looked:** 371 mixed games so far (`cx-17, 18, 21, 22, 24`), 142 default (`cd-19`), 54 unseen (`cu-20`). That is short of the 10,000 mixed questions aimed for, so `cx-22b`, `cx-23b`, `cx-24b` are added
  (seeds 18,600,000 + 20,000 each, same settings, 100 minutes). That is the final size; the look comes after the candidate is fixed in writing.
- **Trial matches `ck-*`, fixed 16:50 UTC, before there is a trial model:** the trial model `charge-trial-1` (first round of lessons only) against the player version, whole games, mixed lists, the same seeds from 19,000,000 for
  four settings: 1, 3 or 6 ends to the judge with the model alone saying who declares, and 3 ends with both answers of "declare or not" to the judge. About 1,500 games each. **Rule:** the candidate uses the setting with the most
  points a game; if that leads 3 ends / model alone by less than 0.3 points, it stays at 3 ends / model alone. Training settings: the one with the highest win chance above the average move in `trial-c1-*`, `trial-c2-*`; the nine nets mix the best ones.
- State at 16:47 UTC: 1,121 games of the first round with 10,122 questions that are no tie, 378 games of the second with 4,317.
- Game 17120004 (stopped after 79 minutes in `cw-20`) is replayed with a probe: not stuck, but one charge of a very large army with 20 listed ends and four throws each; its imagined turns finish one after the other.

## Command, shooting and fight models (started 2027-01-01, approved by the user the same day, side by side with charge)

Written down before anything is built.

- **The position:** the same cards as for movement, setup and charge. Nothing is added to it. A new number about the position needs the user's approval first.
- **The move:** these phases have moves of another kind ("this unit does this to that unit"), which the card of a movement can't say. The move is told with numbers of the approved kinds only: the cards of the unit that
  acts and of the unit it acts on, before and after (after = as expected), the pair card between them, what kind of action it is, and what it costs or pays (Command Points, points). Every report lists this under "Different".
- **The judge's estimate stays out of the input** (the user allowed that for movement only), and so does any hand-written value of a move (the "bonus" or the nudges of today's expert).
- "What's missing" check before training, same rule as for setup and charge. Lessons, exam and matches are written down here before they are played.
- Expectation, from step 1: no proven room in these three (51.0%, 46.8%, 48.0% wins with much harder thinking). They may well fail check 3; then that is the report.
- Seeds and job names: shooting `sh?-*` from 21,000,000, fight `fi?-*` from 23,000,000, command `co?-*` from 25,000,000 (? = w what's missing, l lessons, x exam mixed, d exam default, u exam unseen, k trial matches, m check 3).
- **If a check fails** (the user, 2027-01-01, 16:10 UTC: "keep going until all four phase models are done"; written down before any result of charge, command, shooting or fight): the same rule as for setup. Another try with
  more lessons, another size or other settings of the same model, with exam games and matches nobody has looked at; every try is counted and reported, so that passing is not a matter of guessing often. Inputs, what it learns
  from and the four checks stay as agreed. "Done" = all four checks passed. If a phase shows no room for a model of this kind, that is reported with the numbers as "failed"; nothing else takes its place.

## The melee fault (found 2027-01-01, 17:10 UTC, by the plan for the fight model)

- **Fault:** the fight expert named models by id ("m1"), the dice step only knows their place in the unit ("0"). The order was accepted and nobody swung. Player version 1.249.0, two whole games (seeds 17041001, 17041002): 107 of 143
  melee weapons rolled nothing, 20 wounds lost in all fights together. After the fix, same seeds: 0 of 31 without dice, 111 wounds. There since the first draft of the experts. Test: `test/melee-dice.test.ts` (fails on the old code).
- Also mended at the same time: cards with points waiting were thrown away (the points were lost); imagined turns always drew the cards in the order of the alphabet, now each has an order of its own.
- **What it touches:** every practice game, play-out and match so far. So also the judge, the movement model and the setup model, and step 1's "no room" numbers for charge and fight. The charge lessons, exams and trial trainings
  (`cl-*`, `cx-*`, `cd-*`, `cu-*`, `charge-trial-1`) are **thrown away**; nobody looked at the exams.
- **Checked again on the repaired code, whole games, mixed lists, 60 minutes each, fixed before any game:** (A) movement model, `rm-*`, helpers 1 to 10, seeds 27,000,000 + 20,000 a helper: today's movement model against the same version
  without it. (B) setup model, `rs-*`, helpers 11 to 20, from 27,200,000, the same way. (C) trained judge, `rj-*`, helpers 21 to 28, from 27,400,000: the player version against the same with the hand-written judge. (D) `rc-29`, 27,560,000: 1.249.1 against
  1.249.0. Rule: D36 as before. What fails is reported as failed.
- **Then, in this order:** the rule repairs the three plans ask for (below), new practice games, the same judge trained again on them, and only then new lessons, so that nothing is taught twice. Model shapes, inputs, teacher and checks stay as agreed.

**Results of the checks on the repaired melee** (1.249.1; whole games, random lists of the trained armies, both seats; 18:30 UTC):

| Check | Games | Wins (95% range) | Points (95% range) | Rule D36 |
|---|---|---|---|---|
| A. Movement model (version 3) against the same without it | 2,024 | **55.9%** (54.4 to 57.4) | +4.4 (3.6 to 5.2) | passed |
| B. Setup model against the same without it | 2,504 | **52.4%** (50.9 to 53.9) | +2.7 (2.0 to 3.5) | passed |
| C. The trained judge in the player version (`judge-3`, half and half) against the hand-written one | 2,080 | 49.3% (47.8 to 50.8) | −0.2 (−1.0 to 0.5) | **failed** |
| D. 1.249.1 against 1.249.0 | 232 | **76.5%** (72.0 to 80.8) | +16.2 (14.1 to 18.2) | passed |

- Both phase models stay as they are. They were checked on mixed lists only; the two default lists and the unseen units were not repeated.
- C: `judge-3` learned from games of the two default lists with broken melee. On mixed lists it adds nothing any more. Nothing is swapped in the game for that: the judge is no part of a phase model, and a swap is the user's decision.

**The re-checks on the other lists, written down before the games (19:30 UTC).** While the judge is trained, the movement and the setup model are checked again on the two groups A and B left out: the default lists (`rmd-*`, `rsd-*`,
the version players have now with and without the model) and the unseen units (`rmu-*`, `rsu-*`, the half general, half hand-written judge on both sides). `scripts/recheck-others.sh`, 40 minutes, seeds 27,600,000 + 20,000 a helper,
every finished game counted once all are in. Asked: not clearly worse on the default lists (the 95% range of wins not wholly below 50%); the unseen units are only reported.

Results (20:15 UTC; 16 helpers, every game ended, none broke off):

| Model | Lists | Games | Wins (95% range) | Points a game | |
|---|---|---|---|---|---|
| Movement | default | 1,748 | 49.7% (47.7 to 51.6) | +2.2 (1.2 to 3.2) | passed: not clearly worse |
| Setup | default | 1,920 | 52.9% (50.9 to 54.9) | +2.2 (1.3 to 3.2) | passed |
| Movement | unseen units | 488 | 52.2% (48.9 to 55.6) | +1.2 (-0.4 to 2.7) | reported |
| Setup | unseen units | 864 | 51.8% (49.1 to 54.5) | +0.9 (-0.4 to 2.2) | reported |

Played before these later rule repairs: two profiles of one gun (1.250.1), several copies of a gun on one model, a leader's gun of the same name as the unit's.

**Step 1 again for the fight and the charge, written down before the games (20:20 UTC).** Their first numbers (fight 48.0%, charge 51.9%) come from games in which strikes hardly did anything. The same test with the same settings
(`+boost:<expert>:3:8x6` on one side, the version without trained models on both, because `+boost` leaves those out; default lists, as then): `w2f-*` and `w2c-*`, 45 minutes on 4 helpers each, seeds 32,800,000 + 20,000 a helper,
all finished games counted once all are in. It only says what may be expected: it changes nothing about the order of work or the checks.

Result (21:55 UTC), all games counted: thinking harder in the **fight** wins 52.9% (50.4 to 55.4), +1.6 points a game (+0.4 to +2.8), 1,024 games; in the **charge** 55.1% (52.4 to 57.9), +4.9 points (+3.4 to +6.3), 722 games. So with working strikes there is
room in both. The command phase (51.0%) and shooting (46.8%) were not measured again; their numbers come from games with the old, broken strikes too. One batch of fight games lost 2 pairs to the "not a number" fault, and that fault can have cost the harder thinking a little in others.

**What's missing, the fight (20:20 UTC).** `fiw-*` on 4 helpers, 40 minutes, mixed lists, the fight builder's list (2b036f2), seeds 23,000,000 + 20,000 a helper, judge `mix:0.5:weights/general-judge-2.json`, `--share=0.5 --mix=3,3,6 --dice=8`.
The rule is the one used for movement and setup: the best random legal move is chosen on half of the throws and compared with the best listed one on the other half; if random is better (95% range above 0) for pile-ins, consolidations or
strikes, that list is mended before any lesson is made.

Result (21:25 UTC): 52 games, 354 decisions, 198 of them with enough moves of both kinds to compare. Best random minus best listed: **-0.7% win chance** (-1.4 to +0.0). Consolidations -1.4% (-2.5 to -0.3), pile-ins +0.1% (-1.1 to +1.3),
strikes -0.3% (-2.2 to +1.5, only 16 decisions: little evidence). Nowhere above 0, so by the rule the list is not changed. Random moves stay among the lessons, so a gap in the strikes would still show there.
Also seen: what today's expert picks first is worth no more than the average legal move (-0.1%, -0.3 to +0.1). So either there is much to learn here or the choices of this phase hardly matter; the exam will tell.

**The judge trained again, written down before the games (18:45 UTC).** Practice games `p3-<helper>`, 45 minutes on every helper that is not building or reviewing (about 20), seeds 29,000,000 + 20,000 a helper, played by the player version on the code with the rule repairs.
Same nets, inputs and settings as `general-judge-2` (`training/judge.sh`), every seventh game the exam. It replaces `general-judge-2` as the judge of the lessons if it is better on that exam (95% range of the difference above 0), and in a
match on mixed lists (`jm-*`, seeds from 30,000,000, `mix:0.5` of each, the rest the player version) is not clearly worse. Otherwise `general-judge-2` stays and that is reported.

Result of the exam (20:17 UTC): 6,181 practice games on the repaired rules (5,289 to learn from, 892 for the exam; 98 games left out because they never ended). `general-judge-3` **0.3642** against 0.4198 for `general-judge-2` (lower is better):
better by 0.0556 (0.0351 to 0.0743); it names the winner in 83.6% of the positions, `general-judge-2` in 80.1%, the points alone in 67.3%. First half passed. Two things to know: `general-judge-2` learned from games in which melee hardly worked;
the practice games still have the gun faults found at 20:00 (two profiles, several copies, a leader's gun). The match: `scripts/match.ts`, 20 minutes on 9 helpers, seeds 30,000,000 + 20,000 a helper, all finished games counted once all are in.

Result of the match (20:47 UTC): 1,248 games, all ended: **50.9%** wins (49.0 to 52.9), **+1.5 points** a game (0.6 to 2.5). Not clearly worse, better on points: **`general-judge-3` is the judge of the lessons from now on** (`--judge=mix:0.5:weights/general-judge-3.json`,
and the start of every new net's position part). `general-judge-2` stays where it was trained in: as an input of the movement model. Nothing changes in the game players have.

**Charge, lessons and exams again, written down before any is played (20:50 UTC).** Everything as fixed on 2027-01-01, 13:30 UTC (above), with these differences: judge `general-judge-3`, new names and seeds, and the rules of the web game frozen first.
- **Frozen rules:** lessons start once three rule repairs are in: a leader's weapon of the same name as the unit's (LEADER-WEAPON), several copies of a gun on one model, units that cannot move and charge. The commit is named in the job's first line here.
  After that no change of the rules reaches the lessons, because dealing plays the games again.
- **Frozen at 21:17 UTC: commit `122df7b87`.** Lessons and exams are played and dealt on these rules. If the running review of the gun repairs still finds a real fault, it is mended and written here, and what was played before is dealt on the frozen commit or thrown away, before any exam is read.
- 21:28 UTC: the review of the gun repairs found one real fault: since LEADER-WEAPON the new AI did not fire a leader's own version of a gun. Mended; **the frozen commit is now `57d15a80e`**. The lessons of the first minutes (`cn-3, 4, 5, 6, 7, 15, 21`) were thrown away and started again with the same names and seeds.
- 21:50 UTC: three more faults found by the reviews, and what they mean for the running lessons (`cn-*`, all played on `3b90568dd`):
  (a) the Army Builder let exclusive wargear options stack, so 40% of the random lists hold a unit with more weapons than its datasheet allows (4% of the units). Mended for players and for all lists made from now on. The running lessons keep their lists:
  the rules and the places are right, a few units shoot better than they may. Exams and matches use the mended lists. (b) a rehearsed attack could leave its wounds on the AI's own copy (about 1 in 200 rehearsals: mines, Tank Shock, some shots). Charge moves do no damage, so the charge lessons are not touched.
  (c) a destroyed model that is still to fight ("Too Arrogant to Die") made every estimate "not a number" until it had fought: 0 cases in 43,164 estimates of two charge-lesson games. Because of (a) the lessons are dealt, and the trial nets trained, on a checkout of `3b90568dd`, not on a later commit.
- Order: every free machine plays lessons first (200 minutes each); the exam games are played while the trial nets train, on machines that are free then: mixed on six, default on one, unseen on one.
- "What's missing" again: `cnw-16`, `cnw-17`, 40 minutes, seeds 34,000,000 and 34,010,000, `--mix=4,0,4,8 --dice=4 --share=0.5 --all`. Same rule: the list is mended if the best random end beats the best listed one (95% range above 0). It may run before the freeze: it is about places.
  **Result (21:55 UTC):** 34 games, 624 decisions, 316 with enough moves of both kinds: best random minus best listed **+0.3%** win chance (-0.6 to +1.3). The list stays; the charge model may be trained. On average the listed `first` ends are +0.2%, `grid` +0.3%, random +0.4%
  and standing still -1.9% against the average of all moves. What it cannot exclude: a gap of up to 1.3%.
- Lessons: `cn-<helper>`, `--all --share=0.1 --mix=3,0,3,2 --dice=1`, seeds 34,100,000 + 20,000 x (helper - 1). Aim: 30,000 decisions that are no tie.
- Exam, not looked at before the candidate is fixed in writing: `cnx-*` mixed (from 34,800,000 + 20,000 a machine, aim 10,000 questions, or what six machines give in 300 minutes each; without `--all`, `--share=0.5`), `cnd-*` default (`--default`, from 35,000,000), `cnu-*` unseen (`--exam`, from 35,050,000).
  All exam games are played, and later dealt, on commit `ccd5441a0` (the mended lists). `cnx-1` started 22:15 UTC. State of the lessons then: 707 games, 6,190 decisions that are no tie, from 19 machines.
- 23:00 UTC, 2,000 games with 17,742 decisions that are no tie: helper 17 trains the first trial model of this round, `charge-trial-2` (nine nets, `training/nine.sh`, started from general-judge-3), and then the trial settings `trial-c3-*`. The trial matches `ck-*` compare the same
  four settings as written down at 16:50 UTC, with the same rule. They are played on the newest main branch, the same code on both sides. Once 30,000 decisions are in, most of the lesson machines go on with the other phases and the exams; the candidate is trained on every charge lesson there is.
- 23:30 UTC: `charge-trial-2` is trained (20,769 decisions of 2,009 games; helper 17, b41cb5fed). Trial matches, 100 minutes on two machines a setting, mixed lists, whole games, against the player version on the same code: `ck-k3-*` (helpers 3, 4), `ck-k1-*` (6, 7),
  `ck-k6-*` (15, 21), `ck-j3-*` (10, 13; the judge has the last word on declaring). Every setting plays the same seeds: 19,000,000 on its first machine, 19,020,000 on its second. All finished games are counted once all are in. Rule as written down at 16:50 UTC.
- 23:40 UTC: 27,214 decisions of 3,024 games. Helpers 24 (fight), 25 (command), 27 (shooting) and 28 (`cnx-28`, seeds 34,820,000) leave the charge lessons; 5, 8, 9, 14, 16, 18 go on until 30,000 are in.
- 2 January 00:05 UTC: 29,636 decisions of 3,272 games plus the last hand-ins; the six machines left move on: exams `cnx-9` (34,840,000), `cnx-14` (34,860,000), `cnd-16` (35,000,000), `cnu-18` (35,050,000) on ccd5441a0; fight lessons `fil-5` (23,260,000) and `fil-8` (23,280,000).
- **The day in the lists.** A made army list carries the day it was made, so its print changes at midnight and the dealing scripts refused every game of the day before. Mended in 419d68ab4 (`sameLists`): cherry-pick it on every frozen commit before dealing there.
- **Shooting, "what's missing" result** (`shw-11`, `shw-19`, `shw-26`, 2 January 00:10 UTC; 74 decisions with both kinds from 15 games, eight throws each): best random minus best listed -0.3% (-0.8 to +0.2); random clearly better in 16%, clearly worse in 16%.
  By the rule the list stays, and training for shooting is allowed. Not shooting at all is worth -0.9% (-1.3 to -0.5), today's first picks +0.3% (+0.2 to +0.4).
- **Trial trainings `trial-c3-*`** (helper 17, 24,512 decisions of 2,704 lesson games, each examined by a net that never saw the game; against today's expert with its nudges): win chance of the first pick +0.44% (base), +0.49% (`--decay 0.3`), +0.25% (`--pick 0.5`);
  same choice as the harder thinking +0.5, +0.8 (0.1 to 1.4) and +2.9 points (2.3 to 3.5). `--wide` had no effect: with `--start` the size is the judge's. A last round `trial-c4-*` tries mixtures of the two. No exam game was touched.
- **Trial trainings `trial-c4-*`** (31,127 decisions of 3,418 lesson games; against today's expert): win chance of the first pick / same choice in points: `--decay 1` +0.51% / +0.5, `--pick 0.1 --decay 0.3` +0.46% / +2.5, `--pick 0.25 --decay 0.3` +0.36% / +2.8, `--lr 3e-4` +0.45% / +0.4,
  `--batch 256` +0.40% / +0.3.
- **The charge candidate, fixed 2 January 01:10 UTC, before any exam game (`cnx`, `cnd`, `cnu`) was opened:** nine nets on every `cn-*` lesson with the settings of `training/nine-charge.txt` (a little of `--pick` keeps the whole win chance and agrees with the harder thinking more often),
  job `charge-candidate-1`. How many ends go to the judge and who says who declares: from `ck-*`, by the rule of 16:50 UTC.
- 01:20 UTC: the candidate is trained (36,273 decisions of 3,418 games, 28,180 to learn from, helper 17, 90fdf8572) and is `weights/general-charge-1.json`.
- **The exam of the charge candidate, fixed 01:25 UTC, before any of its games was opened:** every `cnx-*`, `cnd-*`, `cnu-*` file handed in by 02:10 UTC (at 01:19: 6,761, 2,327 and 1,206 questions), once, with `general-charge-1`, dealt on ccd5441a0 + 419d68ab4. Questions whose answers all
  came to the same are left out, for the model and for today's expert alike. Check 2 is passed when, on the mixed lists, the model's first pick is the same as the harder thinking's more often than that of today's expert with its nudges (95% range above 0); the win chance of the picks,
  "declare or not" and the end of the move apart, and the two other groups are reported beside it. Exam games handed in later are kept unread, for a second try if one is needed.
- **Trial matches `ck-*`, result (01:35 UTC; the first trial model `charge-trial-2` against the player version, mixed lists, every finished game, all games ended):**

  | Ends to the judge, who declares | Games | Wins | Points a game |
  |---|---|---|---|
  | 3, the model alone | 1,464 | 52.4% (50.7 to 54.1) | +2.8 (2.0 to 3.6) |
  | 1, the model alone | 1,176 | 54.1% (52.3 to 56.1) | +3.0 (2.1 to 3.9) |
  | 6, the model alone | 1,396 | 51.7% (50.0 to 53.4) | +2.5 (1.7 to 3.2) |
  | 3, the judge declares | 1,392 | 53.2% (51.5 to 54.8) | +1.6 (0.8 to 2.4) |

  The best leads 3 ends / model alone by 0.2 points (on the same seeds 0.0, -0.9 to +1.0), less than 0.3, so by the rule of 16:50 UTC it stays at **3 ends, the model alone declares**: `+charge:weights/general-charge-1.json:3:1`.
- **Check 3 of charge, fixed 01:40 UTC, before its first game:** that version against the player version, whole games, the same frozen code for both (the commit of this note), two runs of 90 minutes a machine:
  `cm-*` mixed lists on helpers 3, 4, 6, 7, 10, 13, 15, 1, 9, 14, 28 (seeds 19,100,000 + 20,000 each in this order; second run + 500), aim 13,000 games; `cmd-*` the two default lists on 16 and 21 (19,400,000; 19,420,000); `cmu-*` unseen units and army (`--lists=exam`) on 18 and 17 (19,450,000; 19,470,000).
  All finished games are counted, once all are in. Passed by rule D36: on the mixed lists the 95% range of wins above 50%, or the range of points above 0 with wins at least half; not clearly worse on the default lists; the unseen group is reported.
- **Check 1 of charge: passed** (`test/general-charge.test.ts`, "a real model", with `general-charge-1`).
- **Check 2 of charge: passed** (02:10 UTC, looked at once; 45 files, 9,841 questions; helper 17, 88c8143fe, `exam-charge-1.txt`). Mixed lists, 755 games, 5,931 questions that are no tie; today's expert with its nudges against the model's first pick:

  | | Questions | Same choice, today | Same choice, model | Difference | Win chance against today |
  |---|---|---|---|---|---|
  | all | 5,931 | 33.2% | 35.7% | +2.6 points (1.3 to 3.8) | +0.70% (0.42 to 0.98) |
  | where the charge ends | 4,608 | 25.1% | 28.9% | +3.7 points (2.2 to 5.3) | +0.90% (0.55 to 1.25) |
  | declare or not | 1,323 | 61.2% | 59.6% | -1.6 points (-3.7 to +0.5) | -0.01% (-0.28 to +0.26) |

  The gain is all in where a charge ends; whether to declare it does no better than today's expert. The best three ends and then the judge: +0.5 points (-0.3 to +1.3), win chance +0.35% (0.14 to 0.56): the judge gives part of the gain away again.
  Default lists +3.5 points (1.7 to 5.4), unseen units and army +4.5 points (1.7 to 7.2).
- **Check 4 of charge, so far:** 60 full games between any two armies (`scripts/lists.ts any any`, seeds 19,480,100 and on) under the referee: 60 ended, none refused, no breach. Types, lint and build pass; the suites are running.
- **Lesson and exam games lost to memory: cause found and mended** (helper 8 and I, independently). The sight grid of a board (`gridOf`, kept for the next game on the same board) held the table of the first game on it, and through it every position and card worked out in that game: memory grew from game to game (after clearing up, over five games: 208 to 349 MB, and 155 to 414 MB of number tables outside the heap). The grid now keeps only the walls. Five games replayed: byte for byte the same, memory flat, peak 1.8 GB for 2.5. Test: "a finished game can be forgotten". The kills themselves (4 to 5 GB) did not come back in two replays, so that this was their whole cause is not proven. Lessons and exams made before this lost some games, mostly long ones; check 3 of charge runs on the old code and can lose some too.
- **Check 4 of charge: passed.** 60 of 60 full games clean (above); web unit tests 761, engine 5,459, new AI 228, none failed; types, lint and build pass. Not seen in the browser: the web game does not have this model.
- **Command, first trial (not the exam):** 10,264 decisions of 922 lesson games, each examined by a run that never saw its game: same choice as the harder thinking 55.2% against 45.3% for today's expert (+9.9 points, 8.7 to 11.1), win chance +0.53% (0.36 to 0.70). Best in the Command phase itself (+12.8 points, +1.20%); no better in reactions (-0.19%) and in the questions of the cards (-0.28%).
  Settings tried on the same lessons (03:13 UTC; the model alone against today's expert, all with `--slower 1 --decay 0.3` unless said; same choice in points, win chance):

  | | Same choice | Win chance | Reactions, win chance | Questions of the cards, win chance |
  |---|---|---|---|---|
  | as it is | +9.9 | +0.53% | -0.19% | -0.28% |
  | pick 0.1 | +13.9 | +0.65% | +0.04% | +0.18% |
  | pick 0.25 | +14.5 | +0.66% | +0.11% | +0.23% |
  | every decision weighs more evenly (even 0.5) | +11.8 | +0.67% | +0.20% | +0.22% |
  | decay 1 | +10.3 | +0.54% | -0.28% | -0.18% |
  | new parts learn three times as slowly | +10.9 | +0.58% | +0.10% | -0.24% |

  With the judge picking among the best three it gives some away (+0.27% to +0.40%), all of it in reactions (-0.62% to -0.81%). Next: pick and even together, then on the full lessons.
- **Shooting and fight, first trials (03:57 UTC; lesson games, as for command; the model alone against today's expert):**

  | | Shooting (8,410 questions, 465 games) | Fight (6,680 questions, 1,445 games) |
  |---|---|---|
  | as it is | +1.1 points, win chance -0.04% | -0.2 points, +0.08% |
  | pick 0.25 | +3.3 points, +0.02% | +3.7 points, +0.29% (0.06 to 0.51) |
  | pick 0.25 and even 0.5 | +3.6 points, +0.01% | +2.5 points, +0.19% |

  Shooting gains in agreement only in overwatch (+9 points) and not in win chance; its own shooting is level (+0.4 points). Fight gains in consolidation (+5.7 points, +0.46%). Command with pick 0.25 and even 0.5 together: +14.9 points, +0.63%, no better than either alone.
- **Trial matches of the command model, written down 04:20 UTC, before the first:** `farm/command-trial-1.json` (nets 0, 3 and 6 of `training/nine-command.txt`, on the command lessons of 04:10) against the version players have, mixed lists, seeds from 25,700,000, the same for both: `cok3` best three to the judge (the default) and `cok1` the model alone. Kept: best three, unless the model alone wins at least 1 point more often on the same games. Only for choosing this setting; not check 3.
- **How much is there to win? (04:50 UTC, `training/room.py`.)** Choose the best of the offered moves on some of the dice throws, score it on the others against today's expert's move: what a model that copied the harder thinking perfectly could gain for each decision, without luck. From what was there already:

  | | Chosen on | Win chance | Decisions, games |
  |---|---|---|---|
  | command | 1 throw | +0.74% (0.47 to 1.02) | 1,550, 164 |
  | fight | 7 throws | +0.68% (0.31 to 1.05); pile-in +0.9%, consolidation +1.2%, the rest about 0 | 291, 52 |
  | shooting | 7 throws | +0.04% (-0.34 to +0.42) | 312, 15 |

  Shooting: even the harder thinking itself hardly does better than today's expert among the moves it is offered. Few games: being measured on more (seeds from 20,998,000, 8 throws, here). This is measuring only; the lessons, the exam and the matches stay as agreed.
- More lessons and other settings (04:35 UTC): fight 9,330 questions: pick 0.25 +2.7 points, +0.18%; pick 1 +3.1, +0.23%; pick 0.25 with decay 2 +3.3, +0.23% (0.04 to 0.42). Shooting 11,688 questions: +3.5, 0.00%; +2.7, -0.13%; +3.5, -0.03%.
- **One pair of check 3 of charge did not end: seed 19122544** (`cm-4b`), both games stuck in deployment: two Ork armies, the last unit (two Squigbuggies, 150 mm) had no room. Nothing to do with charging: both sides set up with the same code. Cause: the plans see units as circles; one that looked roomy was followed although only a plan with the real bases still fitted everybody. Mended after the matches (1.250.4, `keepsRoom`): once any plan runs out of room, a unit only goes down where everybody else still fits with real bases, and the plan that does fit is always among the choices. Same speed (36 s against 33 s for both armies' setup of that game on a busy machine). The pair counts as not ended and is left out of the wins; named in the report.
- **Check 3 of charge: passed** (05:34 UTC, counted once, when all 30 runs were in; 10,949 different seeds; code 3fa445746 on both sides; `general-charge-1`, 3:1, against the version players have):

  | Lists | Games | Wins | Points a game |
  |---|---|---|---|
  | mixed (must pass) | 14,544 | 54.0% (53.5 to 54.6) | +3.3 (3.1 to 3.6) |
  | default | 4,940 | 57.1% (55.9 to 58.3) | +4.8 (4.3 to 5.3) |
  | unseen units and army | 2,412 | 52.6% (51.3 to 53.9) | +2.3 (1.7 to 2.8) |

  One pair of 7,273 did not end (deployment, both sides; above) and is left out. No crash in any run.
- **So charge has passed all four checks. It is not in the game:** that is the user's decision, after the match of all models that pass together.
- **Shooting, how much there is to win, more games (06:25 UTC; 719 decisions, 37 games, 8 throws):** chosen on 7 throws +0.07% a decision (-0.10 to +0.24); own shooting +0.04%, overwatch +0.14%. Small for each decision, but there are far more shooting decisions in a game than charges, so it cannot be called nothing yet: the lessons go on to the goal as agreed.
- **The exams of command, shooting and fight, fixed 2 January 06:55 UTC, before any of their games is played:** the judge of the lessons, two throws (`--dice=2`), only moves the phase itself offers (`--mix=3,3,0`), on the code of that phase's lessons plus the memory fix (danger.ts of ad63449e6).

  | | Mixed (must pass) | Default (`--default`) | Unseen (`--exam`) | Share of the questions |
  |---|---|---|---|---|
  | command, d9f2524be | `cox-20` 25,800,000, `cox-23` 25,820,000, `cox-16` 25,840,000 | `cod-25` 26,000,000 | `cou-22` 26,050,000 | 0.3 |
  | shooting, d9f2524be | `shx-29` 21,800,000, `shx-11` 21,820,000, `shx-28` 21,840,000, `shx-9` 21,860,000 | `shd-27` 22,000,000 | `shu-2` 22,050,000 | 0.2 |
  | fight, 8b9440f5a | `fix-26` 23,800,000, `fix-19` 23,820,000, `fix-5` 23,840,000, `fix-8` 23,860,000, `fix-24` 23,880,000 | `fid-17` 24,000,000 | `fiu-18` 24,050,000 | 0.5 |

  Aim: 5,000 questions on mixed lists that are no tie, for each phase. Each exam is opened once, with one candidate fixed in writing first. Check 2 is passed when on mixed lists the model's first pick is the harder thinking's more often than that of today's expert (95% range above 0), as for charge. What is played after that stays unopened for a second try.
- Shooting, how much there is to win (06:47 UTC; 871 decisions, 47 games): chosen on 7 throws +0.21% a decision (0.04 to 0.38). There is something to win.
- Trials on more lessons (06:47 UTC; pick 0.25, decay 1; the model alone against today's expert): fight 14,577 questions +3.1 points (2.2 to 3.9), win chance +0.33% (0.17 to 0.49); shooting 18,472 questions +3.9 points (3.2 to 4.6), +0.05% (-0.08 to +0.18), own shooting +1.0 points (0.2 to 1.8), +0.10% (-0.02 to +0.22). Both better than with half the lessons.
- Other crowded armies (`scripts/crowded.ts`, the version players have with the mended setup): 102 set up, none stuck.
- **Memory, the second cause found (07:35 UTC):** machine 9 lost a shooting process at 5.4 GB *with* the danger.ts fix (game 21400020, the first of its batch; a kill costs the whole batch of five). Replayed here: the same growth, 1.9 GB to 5.2 GB within two minutes of one turn's play-outs. A look at what is alive at 2.3 GB of heap: about 330 MB. So nothing is held; Node puts its full clean-up off. Why: the containers come with `NODE_OPTIONS=--max-old-space-size=8192`, so each of four processes may take 8 GB of a machine's 15 (found by machine 26; farm.sh now puts its own ceiling last). With `--max-old-space-size=2500` (now in `scripts/farm.sh`; tried with 2000) the same game stays at 1.85 GB. It changes no move. Games lost this way before: lessons of all three phases and some exam games already running; they are the long, heavy ones.
- Trials, 07:25 UTC (the model alone; best three then the judge in brackets): **command** 17,535 questions +15.6 points (14.7 to 16.5), win chance +0.76% (0.65 to 0.88) [+14.0, +0.41%]; within the Command phase +1.43% (1.20 to 1.67). **Fight** 17,087 questions, pick 0.25, drop 0.1: +3.3 points (2.6 to 4.1), +0.27% (0.12 to 0.41) [+2.4, +0.18%]; slow with pick 0.5: +3.1, +0.28%; pick 0.25: +3.1, +0.33% (on 14,577). So for fight, too, the model alone against best three then the judge has to be tried in matches.
- **Trial matches of fight and shooting, written down 07:45 UTC, before the first:** as for command, `farm/fight-trial-1.json` and `farm/shooting-trial-1.json` (three nets each, seeds 0, 3, 6, on the lessons dealt by then; fight pick 0.25, decay 1, drop 0.1; shooting pick 0.25, decay 1) against the version players have, mixed lists: fight seeds from 23,700,000 (`fik3`, `fik1`), shooting from 21,760,000 (`shk3`, `shk1`), the same seeds for best three and for the model alone. Same rule: best three are kept, unless the model alone wins at least 1 point more often on the same games. Only for choosing this setting; not check 3.
- **Shooting, how much there is to win, final (07:46 UTC; 1,075 decisions, 55 games, 8 throws):** chosen on 7 throws +0.20% a decision (0.05 to 0.34), on 4 +0.07% (-0.06 to +0.20); own shooting +0.16% (-0.03 to +0.35), overwatch +0.26% (-0.01 to +0.53). Something, but less than a third of fight and command, and single throws hardly show it, so the model needs many lessons to see it.
- **Check 3 of command, fight and shooting, written down 2 January 08:30 UTC, before any of these games:** the version players have (quick: judge-3, leanings-1, general-movement-3, general-setup-1) with the phase's model against the same without it, that phase's nudges off on the model's side; the same code on both sides. Every finished game of the jobs below, once **all** are in, no look before; rule D36 on mixed lists; not clearly worse on default lists; unseen units and army without errors, strength reported.

  | | Mixed | Default | Unseen (`--lists=exam`) | Mixed games, at least |
  |---|---|---|---|---|
  | command | `km-*` from 26,100,000 | `kmd-*` from 26,400,000 | `kmu-*` from 26,500,000 | 5,000 |
  | fight | `fm-*` from 24,100,000 | `fmd-*` from 24,400,000 | `fmu-*` from 24,500,000 | 10,000 |
  | shooting | `sm-*` from 22,100,000 | `smd-*` from 22,400,000 | `smu-*` from 22,500,000 | 13,000 |

  20,000 seeds a machine; second run of a machine +500. To save time these matches may start as soon as the candidate is fixed in writing, while its exam games are still being played. Check 2 still has to be passed on its own: if it is not, the matches do not count for that candidate's status, and nothing about the candidate is changed after either has been looked at (a new candidate is a second try, with unseen exam games and matches).
- Lessons at 08:20 UTC: command 25,414 useful decisions (2,761 games), shooting 26,224 (1,698), fight 24,661 (6,055). 30,000 was the aim; command's model is trained on what is in when its trial matches end, because its gain is by far the largest and the trials already gain little from the last thousands.
- **The command model plays worse, not better (trial matches `cok3`, `cok1`, counted once, 08:46 UTC, mixed lists, `command-trial-1`):** best three then the judge 932 games, 49.3% wins (47.0 to 51.6), -1.4 points (-2.6 to -0.2); the model alone 922 games, 44.3% (42.0 to 46.5), -3.2 points (-4.4 to -2.1). On the same games alone is 5.2% worse (2.1 to 8.2), so best three would be kept. This in spite of +15.6 points of agreement and +0.76% a decision. **Check 3 of command does not start with these lessons.**
  - By army (solved from the pairs), points a game: best three: Orks -4.9 (±2.4), Custodes +1.0 (±2.5), Marines +0.4 (±2.9); alone: Orks -5.5 (±2.4), Custodes -3.4 (±2.4), Marines -0.1 (±2.7).
  - Likely cause: the lessons end with the enemy's next turn. A call that can be made once a battle (Waaagh!, war cry) is worth +1.43% (0.88 to 1.98) against not making it in round 1 and +5.09% (4.10 to 6.07) in round 2, but in a round 1 lesson 'not now' is never paid for the round 2 call, since the play-out is over by then. So every lesson says: call at once. The same may hold for doctrines and for cards held or discarded at the end of the turn. The study said so beforehand (new-ai-plans/command.md, HORIZON) and also: a longer play-out is a change of the method, ask first.
  - Being measured (`hor-22`, `hor-25`, seeds from 20,970,000 and 20,980,000, not for training): only the rare decisions, four turns long, with the value noted at the end of each turn, so that the same throws show both lengths.
  - Where the points go (46 games, the model alone, seeds 20,996,100+): primary mission 35.0 against 35.0, mission cards 23.4 against 29.0. It throws away 3.7 cards a game (today's expert 0.6) and ends with 6.1 Command Points unused (4.6). It calls the Waaagh! in round 1 every time (14 of 14; today's expert 7 in round 1, 8 in round 2). In the lessons throwing a card away beats keeping it in some 60% of the cases and is the best choice of all in 57% of the turn ends of rounds 1 to 4: a kept card pays in the next own turn, which the lesson does not reach, and the judge at its end values the Command Point more than the card. `hos-25` (from 20,980,500, share 0.3) measures the turn ends with four turns as well.
  - Four turns played out instead of two (`hor-22`, `hor-25`, `hos-25`, 61 games, read 09:39 UTC, still running). Win chance against not doing it, at the end of turn 2 and of turn 4: a once-per-battle call in the own turn +6.9% (±4.1) and -0.9% (±4.6), 59 decisions; in round 1 +7.9% (±4.9) and +1.4% (±6.1), 38 decisions. Throwing a card away +0.1% (±0.5) and -0.4% (±1.3), 38 decisions: **nothing shown for the cards yet**. Doctrines: no clear change. So the early call is overrated by the short lesson; that longer lessons mend the play is not shown. Lengthening them waits for the user's yes.
  - Shooting, 33,726 questions of 1,888 games, model alone against today's expert: pick .1, decay 1, drop .1: +4.1 points, +0.11% (0.02-0.21), own shooting +0.15% (0.07-0.24), best three then judge +0.05%; pick .25, decay 1: +4.0, +0.06% (-0.04-0.15). The nine nets: `training/nine-shooting.txt`, five of them with the first setting.
  - Seed 25700510 that did not end: not the command model. A Trukk destroyed by Tank Shock in the Charge phase kept its passengers inside (today's expert was the one that could not answer a Beacon card). The destroyed-unit steps ran only in the Shooting and Fight phases; being mended for new games (KILLS-ANY-PHASE).
  - The same with 138 games (10:15 UTC; `hor-22`, `hor-25`, `hos-2`, `hos-25`), against not doing it, at the end of turn 2 and of turn 4: once-per-battle call in the own turn +6.1% (±2.0) and +0.1% (±2.9), 167 decisions; throwing a card away -0.3% (±0.3) and -1.7% (±1.3), 121 decisions; holding a card -3.7% (±0.7) and -4.4% (±2.0), 85; doctrine "shoot after advancing" +2.1% both times, 191; the others no clear change. This replaces "nothing shown for the cards yet" above. Both habits of the model (calls in round 1, throws cards away) come from the short lesson. Still waiting for the user's yes.
  - Fight, 29,660 questions of 6,440 games, against today's expert: pick .1, decay 1, drop .1: model alone +3.0 points, +0.22% (0.12-0.33), best three then judge +2.3, +0.15% (0.05-0.25); pick .25: +2.8, +0.16% and +2.3, +0.12%. The nine fight nets use the same settings file as shooting (five with the first setting). The earlier, larger figures (+0.27%, +0.33%) came from fewer questions.
  - **Fight candidate's weights fixed 2027-01-02 11:20 UTC**, before any trial match or exam answer of fight was read: `weights/general-fight-1.json` (sha256 starts c7481f3597acb238), nine nets of `training/nine-fight.txt` on all 242 lesson files dealt by 10:47. Best three to the judge or the model alone: by the written trial-match rule once `fik3-*` / `fik1-*` have ended.
  - **Shooting candidate's weights fixed 2027-01-02 12:00 UTC**, before any trial match or exam answer of shooting was read: `weights/general-shooting-1.json` (sha256 starts 82fcf3f356ccd89a), nine nets of `training/nine-shooting.txt` on all 181 lesson files (32,524 useful decisions, 2,104 games). Best three or alone: by the written rule once `shk3-*` / `shk1-*` have ended.
  - Command, four turns played out, final: 218 games. Own-turn call +6.5% (±1.6) after turn 2, +0.3% (±2.2) after turn 4, 275 decisions; card thrown away -0.3% (±0.2) and -1.4% (±0.8), 261; card held -3.7% and -3.1%, 189; "shoot after advancing" +2.2% and +1.7%, 309.
  - Seed 21762071 (`shk1-15`, not ended) had the same cause as 25700510: Meganobz left inside a destroyed Gunwagon. With KILLS-ANY-PHASE the game ends; on the code of `wt-fight` it does not.
  - **Trial matches of fight, read once at 12:40 UTC, all runs ended: the model plays slightly worse.** Best three then the judge: 6,156 games, 48.95% won (48.17 to 49.74), -0.42 points (-0.78 to -0.06); the model alone: 6,066 games, 48.57% (47.74 to 49.40), -0.31 points. Same games: alone -0.49% (-1.42 to +0.44), so the rule keeps the best three. By armies (best three): Custodes v Custodes -1.4 points, v Marines -1.7, v Orks -0.9; Marines v Marines -0.3, v Orks +0.8; Orks v Orks +1.6. 
    The exam is NOT opened and check 3 NOT started. First the cause is looked for: games, lessons and code side by side, and `hof-*` (fight decisions played out four turns, seeds 23,900,000 to 23,999,999 on helpers 3, 5, 6, 16, 18, 23; a measurement, not lessons).
  - Games that did not end in the trial matches: 23750021 (deployment zone full, both settings), 21756017 (KILLS-ANY-PHASE again), 23734510 (new: an Engaging Consolidation forces two units to fight, 12.08; after the first has fought `fightAfkPlayer` names the consolidating player although the other one has to pick; to be mended after KILLS-ANY-PHASE).
  - **Trial matches of shooting, read once at 12:55 UTC, all runs ended: the model plays better.** Best three then the judge: 7,304 games, 53.81% won (53.00 to 54.63), +2.91 points (+2.51 to +3.32); the model alone: 7,330 games, 54.31% (53.50 to 55.12), +3.30. Same 7,106 games: alone +0.67% (-0.47 to +1.81), less than the 1 point of the written rule: **the best three are kept.** By armies (best three): better in all six pairings, from +1.3 (Custodes v Custodes) to +5.2 points (Marines v Orks).
    These matches chose the setting; they are not check 3. Three games did not end, all KILLS-ANY-PHASE.
  - **Shooting candidate, complete, fixed 12:55 UTC before the exam is opened and before any game of check 3:** `+shoot:weights/general-shooting-1.json:3` (sha256 as above) on commit 49c10f7c01. Check 3 runs as written at 08:30: `sm-*` from 22,100,000 on helpers 1, 2, 4, 7, 8, 9, 10, 11, 13, 14, 15, 17, 20, 21, 22 (in this order, 20,000 seeds each), `smd-*` from 22,400,000 on 24, 25, 26, `smu-*` from 22,500,000 on 27, 28, 29; 100 minutes each. Read once, when all have ended.
- Trial matches `ck-*`, check 3 `cm-*`, `cmd-*`, `cmu-*`: seeds from 19,000,000 as planned (none has been played). This counts as the first try: the faulty one was thrown away before anybody looked at an exam.

**Shooting, fight and command: what is played, written down before the first game (2027-01-01, 22:45 UTC).** The three reviewed parts are on the main branch.

- All on one commit, `d9f2524be` (full suite of the new AI green on it: 222 pass, 0 fail, 1 skipped; started 22:48 UTC on helpers 11, 19, 20, 26). Judge `mix:0.5:weights/general-judge-3.json`, mixed lists (the mended ones).
- **Shooting, "what's missing":** `shw-*`, 40 minutes on 3 machines, seeds 21,000,000 + 20,000 a machine, `--share=0.5 --mix=3,3,6 --dice=8`. Rule as for the other phases: the best random plan is chosen on half of the throws and compared with the best listed
  one on the other half; if random is better (95% range above 0), the list is mended first. Nothing is trained for shooting before it is read. The fight's check is done (-0.7%, list stays); the command list is complete by its making (no random moves).
- **Lessons:** fight `fil-*` from 23,200,000, `--share=0.5 --mix=3,3,2 --dice=2`; command `col-*` from 25,200,000, `--share=0.3 --mix=3,3,0 --dice=2`; shooting `shl-*` from 21,200,000, `--share=0.3 --mix=3,3,3 --dice=1`; + 20,000 a machine.
  23:15 UTC, before any fight lesson was played: `--dice=1` for the fight and for the second command run of each machine too, because a play-out takes about 3 seconds of computing and decisions are what is short.
  Fewer throws on more decisions than the builders proposed (fight 8, command 6): the net averages over decisions itself, as it did for movement, setup and charge. Shooting's lessons hold random plans of their own, so they may start before the check is read.
  Aim: 30,000 decisions a phase that are no tie, or what the machines give in one night; the number reached is reported.
  23:25 UTC: the fight lessons are played and dealt on `8b9440f5a` instead, with four later rule repairs (who may consolidate to an objective, no fight move may end in a wall, no critical hits in Overwatch, [CLEAVE] dice for every weapon). Shooting and command stay on
  `d9f2524be` and charge on `3b90568dd`: of 765 units in 30 random games 16 (2%) have several models with a [CLEAVE] weapon, the others of these repairs are rarer still. Exams and matches of all phases use the repaired rules; the reports say so.
- **Exams:** `shx/shd/shu-*` from 21,800,000, `fix/fid/fiu-*` from 23,800,000, `cox/cod/cou-*` from 25,800,000, with more throws for each question; nobody looks before the candidate is fixed in writing. Their settings are written down before they start.
