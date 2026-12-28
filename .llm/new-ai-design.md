# New AI design (web game)

Status: **draft for correction, 2026-12-28.** Nothing here is built.

How to read it:
- **Sections 1–8** are the design as agreed in discussion.
- **Section 9** lists things assumed but never explicitly agreed. Please check these first.
- **Section 10** lists open questions.

## 1. Goal and scope

| | |
|---|---|
| Target | Beat the best possible human player |
| Armies | Only the two default lists: Custodes (`custodes_moritoi.json`, 2 Telemons) and Orks (`multiple_orkasms.json`, 2 Gunwagons) |
| Runs on | Ideally on the player's device, in a laptop or Mac browser. A server is allowed. |
| Main limit | Training time. Thinking time against a human matters much less. |

**Ground rules**
- 11th edition rules only. Check every rule against the published text before relying on it (section 11).
- Take nothing from the current AI: not its hand-written plans, its games or its results.
- Do not rely on the repo's notes, including their speed figures. We have no reliable speed figure yet.
- Every count in this document (options, replies, dice) is a setting to tune, not a fixed number.

## 2. The design in brief

**Experts suggest. The judge picks. The AI commits to one step, sees the dice, then decides again.**

```
position ──> expert suggests ~20 options
                    │
                    ▼
        imagine the rest of the turn for each option, with dice
                    │
                    ▼
        judge scores each result (chance of winning)
                    │
                    ▼
        check the enemy's reply (quickly for all, fully for the best 5)
                    │
                    ▼
        commit to ONE step ──> real dice ──> start again
```

There is **no fixed game plan**. Add one only if a test shows that it wins more games.

## 3. The parts

Each part can be rebuilt or swapped without touching the others.

| Part | Receives | Returns |
|---|---|---|
| **Expert** (deployment, movement, shooting, charge, fight) | Position, what has been decided so far, number of options wanted | That many legal options |
| **Judge** | Any position, including the middle of a turn | Chance of winning |
| **Placement tool** | A unit, the limits on the move, the goals | The best few legal model layouts |
| **Shared calculator** | Position | Facts: range, line of sight, expected damage, chance of a kill, threat reach |

- Experts never call each other. They meet only through the imagined turns.
- Experts should offer options that are good **and different**: bold, balanced and cautious. No rule says "play aggressively when behind".
- **Known limit:** the judge cannot choose something no expert suggested.

## 4. How a decision is made

Example for one movement decision:

| Step | Work | Imagined turns |
|---|---|---|
| 1. Compare options | 20 options × 5 dice outcomes, to the end of our turn | 100 |
| 2. Quick reply check | Every option, before any is dropped | about 40 |
| 3. Full reply check | Best 5 × 3 enemy replies (bold, balanced, cautious) × 10 dice outcomes | 150 |
| | **Total** | **about 290** |

- Use the same dice for every option where possible, so none wins by luck.
- Choose the enemy's best reply with one set of dice, then **score it with fresh dice**. Otherwise the enemy looks stronger than it is and the AI becomes timid.
- Always include the most damaging attack the rules allow the enemy, even if our own AI would not think of it.
- Look further ahead in rounds 4–5, and when the top options are close.

## 5. Each phase

### 5.1 Deployment
1. Plan about 20 complete layouts for our army, with room for every unit.
2. Test them against several ways the enemy might finish deploying. Score them as going first and second, then average, because the first-turn roll comes later. Keep the best few.
3. **Place one unit:** the one whose spot barely changes across the best layouts, so we lose least by not waiting. First check that it leaves the big units good spots.
4. See the enemy's placement, then **re-plan the whole army**.

- Always include the previous plan as an option. Switch only for something clearly better.
- The plan is a working draft and is thrown away once deployment ends.

### 5.2 Movement
1. Choose moves **one unit after another**, each allowing for the moves already chosen.
2. For each unit, choose the type of move and the destination. The placement tool then arranges its models.
3. Do this about 20 times to get 20 different sets of moves. At the end of each, go back and improve a few.
4. After every advance roll, reconsider the units that have not moved.

### 5.3 Shooting
- Suggest targets for the **whole army at once**, then commit one unit at a time.
- Each unit can shoot, perform an action or hold fire. Shooting costs infantry their hidden status this turn and next.
- Imagine the charges and fights that follow, so the AI sees when casualties would make a charge longer.
- Suggest different firing orders too. Weapons with one good target usually go first.
- Use the chance of a kill, not just average damage.

### 5.4 Charge
Two decisions, because targets are chosen after the roll:
- **Before the roll:** which unit charges next.
- **After the roll:** which targets, where the models go, or no move at all.

Judge the charge, pile-in and consolidation together. The best charge may be the one that later reaches an objective.

### 5.5 Fight
- The enemy makes choices during this phase, so **work through their replies** when choosing which unit fights next.
- Consider the targets, any stratagem, and the stratagems the enemy can afford.
- Three units a side taking turns gives 36 possible orders. Six a side gives 518,400, so in large fights check only the most promising.
- Both players pile in and consolidate in both turns, so this expert also works in the enemy's turn.

### 5.6 Command Points and reactions
- Each expert suggests stratagems for its own phase, with and without, and only when one could change the result.
- **The judge decides whether it is worth the CP.** It sees the CP left, so it can learn to save some.
- In the enemy's turn, the matching expert suggests the reaction. For example, movement handles Rapid Ingress and shooting handles Fire Overwatch.

## 6. Placing models

**One shared tool.** The expert supplies the goals, and the move type supplies the limits. Ten of the 21 units have more than one model. The others need only a spot and a facing.

The tool starts from sensible layouts for the goals, then nudges models and keeps each improvement. It never picks layouts at random. It returns several trade-offs and the judge picks.

| Purpose | Baseline rule | What is measured |
|---|---|---|
| Hide in terrain | Every model within the terrain area (infantry, beasts and swarms only) | Models visible to the enemy next turn |
| Hide behind terrain | No model within that area | Same. Vital for vehicles, which cannot be hidden. |
| Hold an objective | Enough models within the area to win it | OC in the area against what the enemy can bring |
| Screen | A line gives the most width, a curve or loose ring the most area | Ground denied to enemy reserves |
| Set up a charge | Closest model near, wide front | Chance of the charge, models able to fight |
| Shoot | As many models as possible with range and line of sight | Expected damage, chance of a kill |
| Charge | Most models engaged | Models fighting, target surrounded, objective reached |
| Pile in | Bring in models that could not fight | Extra models fighting, consolidation set up |
| Consolidate | Take or contest the objective | OC, exposure next turn, risk of engaging a new enemy |

**Exposure next turn matters most for most units.** Measure it as the damage the enemy could do next turn *after moving*, including shooting, charges and reserves. Being seen by Gretchin is not the same as being seen by a Telemon.

**Check:** on saved positions, compare the tool with a slow search that places every model individually. If the search finds something better, ask which goal was missing. Move to placing every model only if better goals are not enough.

## 7. Judge and training

**The judge learns from finished games:**

| Predicts | Used to choose moves? |
|---|---|
| Chance of winning | **Yes, and nothing else is** |
| Final points, primary and secondary | No, training only |
| Who holds each objective at the end of each round | No, training only |
| Which units survive | No, training only |

**Training loop**
1. The AI plays itself, older versions and, later, the trap finder.
2. The judge learns from the results.
3. On a few turns the AI thinks much harder, and the experts learn to suggest what it chose.
4. A new version replaces the old one only if it wins more.

**Starting point:** simple guides (the rules in sections 5 and 6), not random play and not the current AI.
- Guides only suggest. The judge still picks.
- Always include some options that ignore the guides.
- Remove guides one at a time, once an expert plays as well without them.

**Making it learn faster:** think hard on only a few turns first, then add computers. Build a faster simulator only if real measurements show the need. Start some games mid-battle and with different amounts of CP. Phase out old games.

**Avoiding blind spots**
- **Trap finder:** a separate opponent trained only to beat our AI. Add it once the AI plays reasonably well.
- **Saved positions** where a person beat the AI, retested after every change.

## 8. Building and improving it

**Build order: a simple version of every part first.**

| Step | Done when |
|---|---|
| 1. Check the rules and the three boards | The open rules questions in section 10 are settled |
| 2. Simple experts for every phase, basic placement tool, no learning | It plays complete, legal games with both armies |
| 3. Measure the new AI's speed | We have a figure we trust |
| 4. Train the first judge | **It passes the checkpoint below** |
| 5. Judge chooses between options, one step at a time | It beats step 2 |
| 6. Add enemy replies and deeper thinking | It beats step 5 |
| 7. Train the experts, then add the trap finder | Each new version beats the last |

**The checkpoint that matters most (step 4).** On games it has not seen, the judge must predict the winner better than simply looking at who is ahead on points. **If it cannot, stop and fix that first.** Try more games, a better view of the board or a different kind of judge.

**Finding the weak section:** give one expert far more options and thinking time. If the win rate jumps, that section is holding the AI back. If not, the problem is elsewhere or the expert's whole approach is wrong.

**Swapping a section**
1. Compare old and new on saved positions.
2. Play full games where it is the only difference.
3. Retrain the judge briefly and play again. A judge trained on the old part may undervalue the new one.
4. Keep it only if it wins more. Keep the old one to switch back to.

## 9. Assumed, not explicitly agreed

| # | Assumption |
|---|---|
| A1 | A small **command expert** handles choices with no phase: War Cry, discarding secondary cards, Tactical or Fixed missions |
| A2 | Secret choices (transports, reserves, mission type) **vary** between options of similar strength, so a player cannot prepare for them |
| A3 | Version 1 plays only on the **three existing boards** |
| A4 | Charging suggests for the whole army and commits one unit at a time, like shooting |
| A5 | A draw counts as half a win |
| A6 | The AI never sees hidden information: future dice, undrawn cards, or the enemy's secret choices |
| A7 | The new AI is built beside the current one, which stays in the game until the new one is better |
| A8 | To test a game plan: train with and without one for equal computing time, play 1,000 games with armies swapped equally, and adopt it at 55% or more |

## 10. Open questions

**Needs your decision**
1. **Reserves limit.** The game limits reserves to 50% of points *and* 50% of units. The published rules contain only the points limit (20.01). Is the unit limit a bug to fix before training? It is in `formations.ts`, `deployment.ts` and `FormationsPhase.gd`.
2. **Training budget.** How much are you willing to spend on rented computers?
3. **Strong human players.** Who can test it? Beating our own AI does not prove it beats the best.

**Needs work to answer**
4. **Boards.** Do our three match the official layouts A, B and C for this mission pairing? Not checked.
5. **Speed.** How long does one imagined turn take? Unknown until build step 3.
6. **What the judge sees.** How should a position be described to it, and what kind of model should it be? Not discussed yet.
7. **How much better is "better"?** The number of games and win rate needed to replace a version.

**Biggest risks**
- The judge fails its checkpoint.
- Imagined turns are too slow to train with.
- The AI exploits a rules bug in our game, so its strength is not real.

## 11. Rules this design relies on

Source: [core rules](https://wahapedia.ru/wh40k11ed/the-rules/core-rules/) and [event companion](https://wahapedia.ru/wh40k11ed/the-rules/warhammer-event-companion/), 11th edition.

| Rule | What it says |
|---|---|
| Coherency 03.03 | Every model within 2" of another in its unit and within 9" of all of them |
| Targets 04.02 | Each weapon picks its own target, which must be visible, in range and normally unengaged. All targets are chosen before rolling. |
| Engaged vehicles 17.03 | Monsters and vehicles can be shot while engaged, at -1 to hit in most cases, but not with blast weapons |
| Charge 11.02, 11.04 | Declare within 12", roll 2D6, then choose targets. Moving is optional. Must end engaged with every target and nothing else. |
| Fight order 12.04 | Units with Fights First go first, including those that charged. Players take turns choosing. |
| Pile in 12.03, consolidate 12.08 | 3" each, optional. Models touching an enemy cannot pile in, or consolidate while their unit is still engaged. |
| Cover 13.08 | Every model must qualify. Worsens the attacker's BS by 1. |
| Hidden 13.09 | Infantry, beasts and swarms in a terrain area with light or dense features, if the unit has not shot this turn or last turn. Visible only within 15" by default. |
| Visibility 06.01 | One visible model makes the unit visible |
| Obscuring 13.10 | Such areas block line of sight across them, but not for a model within the area |
| Objectives 14.01, 14.02 | **The terrain area is the objective.** A model counts while within it. The 3" rule is only for objectives that are not in terrain. |
| Actions 16.01 | The unit cannot shoot or charge that turn |
| Vehicles 17.01 | Can move through friendly models in normal and advance moves |
| Reserves 20.01, 20.04 | Up to 50% of points. Arrive wholly within 6" of an edge and more than 8" from enemies. Not in the enemy deployment zone before round 3. |
| Setup (event companion) | Mission type and formations are chosen secretly. The Defender deploys first. The first-turn roll comes after deployment. |
| Command Points | Both players gain 1 in every Command phase. Other sources add at most 1 per round. |

## 12. Options we turned down

| Option | Why |
|---|---|
| Fixed or open game plans | Unproven, and inherited from the old approach. Test later (A8). |
| One model for every phase | Sections could not be improved separately |
| Judge each phase alone | Movement would ignore the shooting and charges it sets up |
| Pick a whole turn and stick to it | Cannot change targets when the dice go better or worse than expected |
| Full reply check for every option | Slow, and wasted on clearly bad options |
| Judge learns only who won | Learns too slowly |
| Random or standard model layouts | Random never reaches the best layout. Standard ones limit it to shapes we thought of. |
| A separate placement tool per move | The same geometry built several times |
| Separate Command Point expert | It would need to understand every phase |
| Starting from random play | Early games teach little, and we do not know our speed |
| Finishing one phase at a time | We could not tell whether movement is good until the rest works |
