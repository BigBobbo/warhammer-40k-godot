# New AI build plan (steps 1 and 2 of `new-ai-design.md`)

**Status:** steps 1 and 2 are done. Web game only. Steps 3 (speed), 4 (first learned judge) and 5 (the judge chooses, one step at a time) are done. Step 6: thinking ahead is proven (a small gain) and in the game as a slower choice; enemy replies are not proven and stay off. Step 7 is **not** done: no expert has a trained model yet. A small table of learned nudges on the hand-written experts is proven (75% wins) and in the game; the first trap finder did not beat it. See "Where this differs from the design". What comes next, and the rules for it, are in `new-ai-phase-models.md`.

**Money:** up to $50 approved on 2026-12-30 for rented computers, step 4 only. None spent.

**Results (2026-12-29)**
- On the official boards: 18 referee-judged games (3 boards, both armies in both seats, 3 seeds), all to the end of round 5 with no refused actions. Before the boards changed: 42 more.
  - Two of the earlier 42 needed a look, and are clean when replayed. In one, the referee did not know that Kult of Speed lets SPEED FREEKS charge after falling back. In the other, a unit destroyed by its own desperate escape was left to the AI's default answer.
- Real browser, on the official boards: 3 full watched games (one per board), 2 full games against the current AI (one per seat), and a person against it from either side with a page reload. None of the new AI's actions refused, no page errors.
- Web suites, typecheck, lint and build pass.
- Against the current AI it has won 1 of 4 games: 42-74 and 55-72 on the old boards, 52-85 (Layout A, Custodes) and 76-51 (Layout B, Orks) on the official ones. Four games say little about strength. It plays legally, not yet well.

## Parts

All in a new package, `web/packages/new-ai` (`@w40k/new-ai`). It imports nothing from the current AI.

| Part | File | Job |
|---|---|---|
| Position | `src/position.ts` | What one seat may know: a copy of the game with hidden information removed |
| Shared calculator | `src/facts/` | Range, line of sight, expected damage, kill chance, threat |
| Placement tool | `src/placement/` | Unit + move limits + goals → best few legal layouts |
| Experts | `src/experts/` | One each for deployment, movement, shooting, charge, fight and command. Position in, N legal options out |
| Judge | `src/judge/` | Position in, chance of winning out. A simple hand-written one for now |
| Brain | `src/brain.ts` | Finds the decision this seat owes, asks its expert, asks the judge, commits **one** step |
| Seat | `web/apps/game` | Runs the brain in a worker, as a player of the real game room |

## How they connect

```
room / headless game → position (redacted) → expert → options → imagine each → judge → one action → room
```

- `createBrain({ experts, placement, judge })` takes every part as an argument, so each can be swapped alone.
- Experts never import each other (checked by a test).
- The engine sees the new AI as a **human** player: every choice is a normal action that the rules check.

## Proof

| Claim | Check |
|---|---|
| Complete games | Full games: 3 boards × both armies in both seats, several seeds, each to the end of round 5 |
| Legal games | A separate referee in the tests, written from the published rules, re-checks every move, shot, charge, fight and reserve arrival |
| No hidden information | Changing hidden cards, dice and secret choices must not change the AI's action |
| Parts swap | A game with each part replaced |
| Works for a player | Browser run of the real web game, with screenshots |
| Nothing else broke | Web tests, typecheck, lint, build |

## Speed (step 3, measured 2026-12-30)

One core of an idle 2.1 GHz Xeon server (4 cores), 3 whole games, official boards A, B and C, both armies in both seats. Command: `node scripts/speed.ts A:custodes:1 B:orks:7 C:custodes:3` in `web/packages/new-ai`.

**One imagined turn: the rest of a player's turn, played out in the AI's head by both seats with the real rules.**

| From the start of | Average | 90% are under | Of which the rules engine |
|---|---|---|---|
| Movement | **0.9 s** | 1.3 s | 0.1 s |
| Shooting | **0.4 s** | 0.5 s | 0.1 s |
| Charge | 0.2 s | 0.4 s | 0.04 s |
| Fight | 0.1 s | 0.3 s | 0.03 s |

- 30 imagined turns per row. With other dice, the slowest run of a turn is typically 1.2 times the fastest.
- Cross-check from whole games: a real turn takes the AI about 0.85 s of thinking, against 0.8 s of thinking in an imagined turn.
- Without the short cut for games nobody follows (D27), an imagined turn takes 2.1 s, not 0.9.
- What it means: in 10 seconds on one core, about 10 imagined turns from the start of Movement. Looking hard at every movement step (15 a turn) is out of reach in a live game. Looking at the best few steps is not.

## The first learned judge (step 4, 2026-12-30)

**It passes the checkpoint.** It learned from 4,318 games of the new AI against itself: boards A, B and C, both armies in both seats. The figures are for 864 of those games, which it never saw while learning or while its settings were chosen.

| On unseen games | Error (log loss, lower is better) | Picks the winner |
|---|---|---|
| Who is ahead on points | 0.505 | 73.3% |
| Hand-written judge | 0.490 | 73.9% |
| **Learned judge** | **0.451** | **78.0%** |

- Better than "ahead on points" by 0.054 (95% range 0.039 to 0.069, counting whole games). It is better in every round. Before round 1 nobody can tell.
- "Ahead on points" got its best form: the chance of winning for that lead, fitted separately for every half round.
- When it says 65%, it happens 66% of the time.
- It is three small networks averaged, reading 302 numbers. Weights: `web/packages/new-ai/weights/judge-2.json`. Code: `src/judge/features.ts`, `src/judge/learned.ts`. Trainer and checkpoint: `training/train.py`.
- The Orks win about 60% of these games. The judge is always asked for one seat, so this does not favour either version in a match.

## Matches between versions

Each pair is one board and one seed, played twice with the armies swapped, so neither the board nor the stronger army decides it. Command: `node scripts/match.ts <version> <version> <first seed> <pairs>`. The range is 95%, counting whole pairs.

| Version | Against | Games | Wins | Points a game |
|---|---|---|---|---|
| **Learned judge** (judge-2), one step at a time | hand-written judge (step 2) | 672 | **58.5%** (55.3 to 61.7) | +5.9 |
| The same, another match | hand-written judge | 312 | 60.4% (55.3 to 65.5) | +7.0 |
| judge-3: the same trained on 7,338 games | judge-2 | 200 | 47.0% (41.5 to 52.0): not better | -0.1 |
| **Blend**: the average of judge-3 and the hand-written judge (by their odds) | judge-2 | 398 | **55.3%** (51.5 to 58.8) | +3.6 (1.4 to 5.6) |
| judge-4 (9,104 games) in the blend | Blend | 98 | 47.4% (39.8 to 55.6): not better | -1.5 |
| Preferences (leanings-1, from 1,785 practice games) on the blend; old ka'tah rule, see below | Blend | 98 | 75.5% (68.4 to 82.7) | +14.2 (11.1 to 17.3) |
| **Preferences**, corrected rules: the version players get | Blend | 232 | **75.0%** (70.3 to 79.7) | +12.9 (10.5 to 15.3) |
| Preferences, second round, full step (244 kinds changed) | the version above | 484 | 48.6% (45.7 to 51.3): not better | -1.4 (-2.6 to -0.0) |
| **Thinking ahead** (`+think:4x6`), corrected rules: the slower menu choice | the version players get | 624 | **53.3%** (50.6 to 55.9) | +2.9 (1.7 to 4.1) |
| Enemy replies (`+think:3x4+reply:1`) | the version players get | 74 | 48.6% (40.5 to 56.8): not proven | +3.0 (-0.6 to 6.5) |
| Enemy replies on top (`+think:4x6+reply:1`) | Thinking ahead | 36 | 50.0% (41.7 to 58.3): not proven, 18 minutes a game | +2.7 (-3.0 to 8.6) |
| Trap finder, bold (239 changes) | the version players get | 576 | 45.6% (42.6 to 48.7): worse | -3.0 (-4.3 to -1.7) |
| Trap finder, careful (21 changes) | the version players get | 624 | 47.0% (44.2 to 49.8): worse | -2.2 (-3.3 to -1.1) |

## What did not work, and faults found on the way (steps 5 to 7)

- **More of the same games** (judge-3): predicts winners better, does not play better.
- **Lessons from long looks:** teaching the judge itself overfits (a few thousand looks are too few). A small table of "which kinds of move are better than they seem" held up on unseen looks, but not in matches: 53.4% of 88 games (45.5 to 61.4) and, without the one for ending the phase, 50.0% of 86. Likely cause: the turn in the AI's head is finished by the quick hand-written judge, so the lesson is about that player, not about this one. Dropped.
- **Practice games that never ended** (1 in 170): "ready" pressed while an aircraft could still go to reserve (23.01), and a fall back with no way out. Fixed; `test/finishes.test.ts`.
- **Endless tries inside an imagined turn:** passengers were set up 6" from their transport. That distance is only for a unit that cannot be set up within 3" (18.04). In a real game the option was turned down; in the AI's head it was tried 800 times, which made 1 look in many take minutes and score a turn that never ended. Fixed; `test/imagine.test.ts`. Matches of the thinking version from before 04:38 UTC on 2026-12-30 have this fault.

- **Sisters of Silence and Custodes tanks used ka'tahs.** Their datasheets do not print Martial Ka'tah; the army converter gives a faction's army rule to all its units. A new web game now takes it off them (`engine/src/engine/new-game.ts`); army files and converter, shared with Godot, are unchanged. In the default army it touched 3 of 10 units, so every match and practice game before 06:00 UTC on 2026-12-30 was played with that fault. The preferences were matched again on the corrected rules and did as well.
- **The whole-game tests played the hand-written version, not the one players get.** Now both are tested (`test/best-*.test.ts`).

- **A second round of preferences does not help.** The full step scored 48.6% of 484 games (45.7 to 51.3) against the first round. Three smaller steps: only effects 3 standard errors from zero 49.0% of 384; 2 standard errors at half size 48.9% of 442; everything at 30% size 48.5% of 406. All dropped: random nudges have given what they can, and the first round stays in the game.
- **Two of about 1,200 match games never ended.** One was a rules fault: a leader whose last bodyguard was removed for coherency at the end of a turn stayed tied to the dead unit and could do nothing more (LEADER-LEFT-BEHIND, fixed for new games). In the other the AI kept rolling its saves while the other player had a stratagem to answer; it now waits. Both games now play to the end.
- **Thinking ahead is a small, proven gain** (step 6): 53.3% of 624 games (50.6 to 55.9) and +2.9 points a game (1.7 to 4.1) against the version without it, on the corrected rules. Every game ended. It takes about ten times as long, so it stays a menu choice of its own.
- **Enemy replies are not proven, and slow**: about 18 minutes a game, against 5 for thinking ahead alone (one core). No clear gain in two matches. The code stays, switched off (D41).
- **The first trap finder found no simple weakness.** One army played the version players get, unchanged; the other tried every kind of option a little more or a little less often, over 2,283 games (`scripts/tune.ts --hunt`). Both opponents made from what won lost their match. Likely cause: those games mostly show how bad the wrong direction is (ending the shooting early costs 7 points), not that going further the right way helps. A stronger trap finder needs a judge of its own, trained against a fixed opponent.

## Where this differs from the design

- **The experts are not trained.** Section 7 says each expert learns to suggest what harder thinking chose. That was only tried in two small forms (teaching the judge, and a small table for movement), without a gain. The preferences (leanings-1) came from random nudges instead: 264 numbers over the six experts and both armies, the same in every position. This was a change of method and should have been listed as a decision. Still to do: a trained model for each phase, matched one at a time.
- **The preferences also choose moves.** Section 7 says only the chance of winning does. They are added to the judge's score.
- **Thinner options than agreed:** movement plans one unit at a time, not about 20 sets of moves for the army; deployment is not tested against enemy layouts, or for going first and second; the fight expert estimates the enemy's answer and does not work through it.
- **Never run:** the test that finds the weak section (section 8).

## Decisions to review

| # | Decision | Why |
|---|---|---|
| D1 | New-AI seats count as human to the engine | Otherwise the engine makes some choices itself, using current-AI logic |
| D2 | The current AI stays the default opponent; the new one is a menu choice ("New AI (early version)") | Design A7 |
| D3 | All 45 boards are now the official ones (Event Companion v1.4), for new web games. They have ids of their own | You asked. The old boards stay for saved games, recordings and Godot. See `new-ai-boards-check.md` |
| D4 | Four engine rules fixed, for **new games only** (saved games keep the old behaviour) | The AI's games broke, or were shaped by, wrong rules. Vehicles paid extra inches for entering terrain areas (TERRAIN-FLAT-COST). A leader's engagement did not count for its unit (ATTACHED-ENGAGED). A unit could stay split in two groups (COHERENCY-ONE-GROUP). Only five of the ten Gretchin could shoot (D-UNIT-WEAPONS) |
| D5 | Those fixes also apply to the current AI's new games; its strategy was not changed. One slip in its move planner was: a detour could send a model off the board or onto a squad mate | One set of rules for everyone. The slip was old, but the "one group" fix made an existing test catch it. Its units can now lose models if it leaves them split |
| D6 | Deploying a unit can now say where its leader stands | Before, the engine put leaders down itself |
| D7 | The room sends open questions again after a refresh of its state | Without it, an AI waited for ever after a page reload in the middle of a question |
| D8 | The production deploy trigger list now includes `web/packages/new-ai` | The app bundles it; a repo test asks for it. The test's exact list of shipped packages gained `new-ai` too. It changes nothing until merged |
| D9 | The test referee allows 0.05" at the end-of-turn "still one group" check, not its usual 0.03" | The engine gives itself 0.05" of measuring slack there. One game had a unit 2.04" apart after a casualty, and the engine did not ask for a model to be removed. Every move the AI makes itself is still held to 0.03" |
| D10 | One existing board test (`rotate-move.test.ts`) now moves the whole squad, not two models of it | Its set-up left the rest of the squad behind, which the "one group" rule forbids. What it checks is unchanged |
| D11 | Missions that score for "one or more central objectives" now count every central objective, also in games started from the Combat Calc | The official cards have two. The engine only knew one |
| D12 | Territory on these boards is the card's own dotted line | The engine used half the board, which is wrong on Layouts B and C. Other boards keep the old way |
| D13 | Fixed a bug the browser games found: the Plunder action was refused in every newly started web game, for people and both AIs, on any board | The game kept terrain outlines in a form the Plunder check could not read. The current AI kept asking and the game stood still |
| D14 | Where a card's drawing and its printed distance differ (pages 22, 24, 29, 41, 46, up to 1"), the board uses the printed distance | The number is what a player would measure |
| D15 | On the official boards, bases joined by the open eye are one terrain area for every mission, and "territory" is the drawn half, not the deployment zone | The cards say so. It changes Vanguard Operation, Booby Trap, Extract Relic, Locate and Deny, Sabotage, Smoke and Mirrors, Determined Acquisition, Search and Scour and Plunder. Other boards keep the old reading |
| D16 | Two of the three hand-written plans of the current AI are no longer picked automatically in new web games. The third still is, and any plan can still be picked by hand | They were made for the old Take and Hold board. The automatic choice only takes a plan made for the board in play |
| D17 | One more engine rule fixed, for new games only: a leader that nobody placed when its unit moved or charged could end in a wall. It now takes the nearest legal spot, or stays | The new AI's test games caught it. The person at the table can still place the leader by hand, as before |
| D18 | Where a mission card lets a unit choose, the button names the choice: which objective, terrain area or enemy unit. If an action names nothing, the first one that fits is taken | The cards say "one", so somebody has to pick |
| D19 | Taking Smoke and Mirrors markers off an objective with Surveil the Foe also ends its "decoyed" status, including for the end-of-battle line | The published FAQ says removing the marker removes the status |
| D20 | "Started the turn within range of an objective" is noted at the start of the turn. Before, the engine looked at where a unit died | That is what the cards say. It also changes Secure Asset, Extract Relic, and Locate and Deny |
| D21 | A unit loses its action if it moves, except to pile in or consolidate. The engine never checked this | Rule 16.01 |
| D22 | Consecrate: the game works out which unit consecrates which objective, so that as many as possible count; the player picks the objectives. A unit left over can do it in a later turn | The card has each unit pick one. Asking unit by unit would be a longer dialog with the same result |
| D23 | Sensor Sweep: the marker is chosen at the end of the turn, when the action completes. "Let the game choose" removes the one its player can best spare | The card says so. The AIs use the same choice |
| D24 | Triangulate is not offered on an objective already triangulated | It could only waste the action |
| D25 | "Destroyed this turn" is this turn and not the battle round, and an Attached unit is destroyed once, with its last model (19.02) | It also changes Meatgrinder, Destroyer's Wrath, Unstoppable Force, Vanguard Operation and Reconnaissance Sweep. Whether the secondary missions count an Attached unit once was not checked |
| D26 | The board shows a letter on every terrain area with an operation marker, and on booby-trapped areas | Without it a player could not tell the markers apart |
| D27 | A room nobody follows (`RoomOptions.alone`) skips checksums, change lists and copies | They exist for online play and were about half of an imagined turn. Same rules, same game: `new-ai/test/imagine.test.ts` compares the two |
| D28 | Training games are played on the machine at hand first. Rented computers only if the checkpoint fails for lack of games | The $50 is a limit, not a target |
| D29 | The learned judge covers the two default armies only. Any other army gets the hand-written judge | Section 1: these two armies |
| D30 | The learned judge reads about 300 worked-out numbers (points, objectives, threats, each unit's strength and place), not raw positions | Needs far fewer games. Can be replaced by a richer view later |
| D31 | Training games: 40% by the book, 60% with small random changes of mind, sometimes for one side only | Otherwise the judge only ever sees one style of play |
| D32 | A draw counts as half a win | Simplest reading |
| D34 | Inside an imagined turn both sides play with the quick hand-written judge. The learned one scores only the end | About 0.35 s a turn instead of 1.2 s |
| D35 | A longer look is only taken in the Movement, Shooting, Charge and Fight phases, for the best 4 options, 4 to 6 dice outcomes each, dropping the worse half half way. Measured since: only moving and charging are worth it, the best few options when shooting or fighting come to the same | The design's 290 imagined turns per decision would take over a minute each |
| D36 | One version beats another when the 95% range of its wins is above 50%, or when the range of its points a game is above 0 and it wins at least half | Fixed on 2026-12-30, after the first 16 games of the step 6 matches had come in (points ahead, wins level), before the rest. Between two learned judges the Orks win about 80% of games, so most pairs split 1-1 whatever the skill; points still show who plays better |
| D37 | The new AI is two menu choices: quick, and "thinks ahead (slower)" | Thinking takes much longer per turn. You can pick the default once you have tried both |
| D40 | Units lose Martial Ka'tah when a new web game starts, not in the army files | The files and the converter are shared with Godot. Saved games keep what they were created with |
| D39 | The champion's judge is half learned, half hand-written | Together they play better than either alone. Likely the hand-written one fills in what the learned one has not seen enough of |
| D41 | Enemy replies stay off in the game, and the match was stopped early | No proven gain for three times the wait. Settling it takes several hundred games, about three hours on ten machines |
| D42 | A leader left behind is freed for new games only | Same rule as the other fixes: saved games keep what they were created with |
| D43 | A player's own infantry can still be set down inside a wall with an ordinary move; the engine does not refuse it. Only moves the game makes itself, and the AI's, were fixed | 13.06 forbids it, but refusing it changes how players drag models. Your call |
| D44 | The engine measures oval bases up to 0.14" too far apart. The new AI keeps that much spare; the engine is unchanged | A change would touch every game and recording with ovals |
| D45 | The new AI's test games now include random lists of Custodes, Orks, Space Marines and Space Wolves (`test/lists-*.test.ts`) | Asked for: any army, any list |
| D38 | The AI never uses a combat disembark (6", hazard rolls, battle-shock) | Only allowed when 3" is impossible (18.04), rarely worth it, and hard to prove impossible |
| D33 | Practice games and matches run in helper sessions. Each hands in its results on a branch of its own (`claude/new-ai-games-1` to `-5`), about 4 KB a game. These can be deleted when training is done | You asked for parallel sessions. The work branch stays free of game data |

### Simple for now

- The AI does not use Unleash the Lions or Into the Fray, and does not get back into transports mid-game.
- Vehicles go round lighter models instead of over them (17.01 allows both).
- The value of cards, abilities and stratagems is a rough estimate read from their text. Card swap limits are hand-written.
- The judge's numbers are hand-written guesses. Learning is step 4.

### Mission cards against the published text

Fixed for new web games, checked against the Warhammer Event Companion v1.4: all 16 primary missions that differed, and Forward Position.

- First: Determined Acquisition, Secure Asset, Surveil the Foe, Purge and Secure, Sabotage, Vanguard Operation, Extract Intelligence.
- Then: Triangulation, Smoke and Mirrors, Vital Link, Extract Relic, Locate and Deny, Death Trap, Consecrate, Delaying Action, Punishment. All but the last three needed their Shooting phase action. Consecrate is **not** an action: the card names the units that destroyed a unit (an earlier version of this note said otherwise).

Still different, not changed:

- **Locate and Deny:** a player going second chooses the five marked areas in their own first Command phase. The card says at the start of the battle.
- **Actions:** a unit that has already shot cannot start one. Rule 16.01 does not forbid it.

### The engine is still looser than the rules here (the new AI keeps to the rules itself)

- Models can end a move inside a wall if they can walk through it (13.06).
- A blast melee weapon may target a unit the attacker's own side is engaged with.
- Pile-in checks engagement per unit, not per model (12.03).
- Vehicle paths are checked against walls about once an inch, so a corner can be cut.
- Into the Fray's conditions are not all checked.
- The board-edge check ignores which way a base is turned, so a sideways vehicle could hang over the edge.
- FLY units can cross enemies without taking to the skies (21.03).
- A fall back in "ordered retreat" (09.07), or a FLY unit's normal move, that goes through enemy models is not refused.
