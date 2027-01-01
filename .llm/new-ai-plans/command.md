# Plan for the command model

Written 2027-01-01 by the study before the building. The faults it lists in the rules and the AI have been repaired since (1.249.1 and the rule repairs merged at 18:30 UTC); numbers about fights and play-outs are from before.

## Decisions


### End of own turn: which cards to score, hold or discard, then end

- **engineActions:** HOLD_SECONDARY{mission_index}, DISCARD_SECONDARY{mission_index}, END_SCORING (web/packages/engine/src/phases/scoring/scoring.ts:124-165; missions/secondary/score.ts, deck.ts:367 voluntaryDiscard)
- **perGame:** 24 whole games (seeds 17030000-17030023, mixed lists, 48 sides, hand judge, quick movement inside). Offered in 5.0 own turns per side: discard in 5.0, a card that scores now (score or hold) in 3.15, worth 2 to 5 VP. Today's expert discards 4.38 cards per side, in 3.6 turns; 37 of the 210 discards paid no CP.
- **optionsPerDecision:** Mean 4.5 actions at the first visit (median 4, max 11), only one option 0 of 240. Mean 2.08 cards that may be discarded. Hand size 2 in 143, 3 in 65, 4 in 15, 5 in 10, 6 to 9 in 7 of 240 turns.
- **cover:** YES, the most important decision of this phase model. It happens every turn with a visible effect (VP now, 1 CP, a card kept for later). FIRST FIX A BUG: today's expert throws away cards that are about to score. 46 of 210 discards had pending_score_vp > 0, 186 VP over 48 sides, about 3.9 VP per side and game at most. Checked with rehearsal in 3 whole games and a fourth cut off by my time limit: of 46 offered 'discard a scoring card, then end' lines (offers, not all taken), 43 ended lower than 'end' (179 VP in total); the other 3 lost nothing (probably the 15 VP cap). The reason is experts/command.ts:126: it only skips a card when cardValue() > 0, and judge/cards.ts knows only some of the cards.

### Swap a mission card for 1 CP

- **engineActions:** REPLACE_SECONDARY_MISSION{mission_index} (engine/src/phases/command/actions.ts:28-95; validateReplaceSecondaryMission in phases/command/phase.ts). USE_NEW_ORDERS was never offered.
- **perGame:** Offered in 5.0 own turns per side, used 0.58 times per side; 4 sides of 48 swapped more than once.
- **optionsPerDecision:** Always 2 cards (the two just drawn) plus 'no'. Never only one option. By the published rule ANY active card may be swapped (2 to 9), once per battle.
- **cover:** YES. A real choice: CP now against a hopeless card. Fix the rule first (see rulesChecked), otherwise the model learns an option real opponents do not have.

### Insane Bravery before a battle-shock test

- **engineActions:** USE_STRATAGEM{stratagem_id: insane_bravery_11e, target_unit_id}, or BATTLE_SHOCK_TEST{unit_id} without it
- **perGame:** Shock tests in 2.52 turns per side; Insane Bravery offered in 1.81 turns per side, used 0.35 times.
- **optionsPerDecision:** Mean 1.54 units when offered, plus 'no'.
- **cover:** YES: 1 CP and once per battle against losing objective control, stratagems and actions. Only 'which unit, or none' is a choice. The order of the tests is not one, so taking the tests stays automatic after the choice.

### Command Re-roll on a failed battle-shock test

- **engineActions:** question kind command_reroll: USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL (engine/src/phases/command/battle-shock.ts, about lines 135-165)
- **perGame:** 1.08 questions per side, used 0.25 times.
- **optionsPerDecision:** Always 2.
- **cover:** NO. Published rule 15.02 does not list battle-shock or leadership rolls. This is an engine error and must not become a lesson. Until it is fixed, leave today's answer in place.

### Combat doctrine (Space Marine armies)

- **engineActions:** SELECT_COMBAT_DOCTRINE{doctrine_key: devastator | assault | tactical}, SKIP_COMBAT_DOCTRINE (engine/src/codex/astartes/doctrines.ts:198-260)
- **perGame:** Offered in 1.56 turns per side (5 turns for each of the 15 Marine sides of 48). Chosen 0 times.
- **optionsPerDecision:** 3 doctrines plus skip, shrinking as they are used (each once per battle).
- **cover:** YES, but only after two repairs. (1) experts/command.ts start() drops the offer silently (default: break). (2) The movement expert cannot use it: experts/movement.ts:150-158 doing() reads unit flags (effect_advance_and_charge and so on), while the doctrine is stored in state.factions, so the play-out never advances and charges. In the one doctrine decision I played out, all three came out equal to 'end' (that game was also nearly lost, win chance 0.06). Read in code plus that one case; not tested further.

### Waaagh! / War Cry (once per battle)

- **engineActions:** CALL_WAAAGH, and the stratagem_window question ork11e_war_cry (engine/src/codex/orks/phases/command.ts)
- **perGame:** CALL_WAAAGH offered in 0.15 turns per side; war-cry window 0.35 per side (17 in 24 games; 17 of the 48 sides were Orks), and every one was answered 'yes' at once (17 of 17).
- **optionsPerDecision:** 2 (yes or no).
- **cover:** YES. Timing is the whole choice, and today it is always taken at the first chance. It is rare, so make sure of enough lessons: always think about it, not with the usual share.

### PLANT_WAAAGH_BANNER

- **engineActions:** PLANT_WAAAGH_BANNER{unit_id}
- **perGame:** 0 in 24 games.
- **optionsPerDecision:** None seen.
- **cover:** NO separate work. If it is ever offered, the generic 'call' kind lists it.

### Unleash the Lions (split a Terminator unit, 1 CP)

- **engineActions:** USE_UNLEASH_THE_LIONS
- **perGame:** Offered in 0.29 turns per side, chosen 0 times (silently ignored by the expert).
- **optionsPerDecision:** Mean 1.11 units plus 'no'.
- **cover:** YES, list it as a generic stratagem. The unit changes its number of models, so 'after' has to come from a rehearsal. If that proves hard, list it under 'not covered', visibly.

### Other stratagems and abilities asked in the Command phase

- **engineActions:** question stratagem_window with reasons command_phase_main, phase_start, phase_end, battle_shock_step_start, command_phase_opponent (experts/stratagems.ts windowOptions)
- **perGame:** Per side: command_phase_main 2.67, phase_start 1.44, phase_end 0.21, command_phase_opponent 0.08, battle_shock_step_start 0.06. Mostly Conservai, Strategic Acumen, Superhuman Focus, Assemblage of Might.
- **optionsPerDecision:** Legal options: main 6.8 (max 48), phase_start 7.8 (max 29), phase_end 2.4. Today's list shows 5.6 and 6.6 of them, because secondary targets are cut to 6. Never only one option.
- **cover:** YES, all offer x target x variant combinations. Everything is told with the unit card, pair card and CP; no stratagem name is an input. Effects that leave no trace on an approved card all look alike to the model: say so in the report.

### Beacon: which of my units carries it

- **engineActions:** secondary_interaction, interaction_type drawer_selects_unit: RESOLVE_BEACON_UNIT{unit_id}
- **perGame:** 0.67 per side.
- **optionsPerDecision:** Mean 7.8 (max 16); only one option 1 of 32.
- **cover:** YES. Every own unit that qualifies. Worth 3 to 5 VP; today a hand rule takes the unit nearest the enemy zone.

### A Tempting Target: which objective the opponent must take

- **engineActions:** secondary_interaction, opponent_selects_objective: RESOLVE_TEMPTING_TARGET{objective_id, player: d.actingPlayer}
- **perGame:** 0.58 per side.
- **optionsPerDecision:** Mean 3.9 (max 4), never one.
- **cover:** YES. The chooser is the opponent of the card's owner, so the value is read from the chooser's side.

### Primary mission choices: guards, condemn, relic set-up, card action

- **engineActions:** RESOLVE_GUARDS{guards}, RESOLVE_CONDEMN{unit_ids}, RESOLVE_RELIC_SETUP{feature_ids}; question card_action: RESOLVE_CARD_ACTION{targets} / SKIP_CARD_ACTION
- **perGame:** Guards prompt open in 81 of 480 phase visits (41 of 240 Command turns, 0.85 per side), never asked: the game picks. Condemn 10 turns (0.2 per side), relic 1 in 24 games. Card action 4 questions in 24 games (all Extract Relic).
- **optionsPerDecision:** Card action 2. Guards: product over the objectives of (units that qualify + none). Condemn: subsets of up to 3 of the units that qualify. Not counted exactly.
- **cover:** LATER, not in version 1. Guards is the only common one. These are legal but not in availableActions, so they need their own listing from pendingGuardChoice (missions/secondary/interactions.ts:337), getPendingCondemnChoice11e (missions/primary/prompts.ts:394) and getPendingRelicSetup11e (prompts.ts:480). Until then the game's automatic pick stands. Report it as not covered.

### Out of coherency: which model is removed

- **engineActions:** coherency_removal: REMOVE_MODEL...
- **perGame:** 0.27 per side (13 questions).
- **optionsPerDecision:** Mean 2.1, only one option 4 of 13.
- **cover:** NO. Forced and tiny; keep the rule (the model worth least).

### Leaving the table at the end of a turn

- **engineActions:** end_turn_redeploy: END_TURN_REDEPLOY / DECLINE_END_TURN_REDEPLOY{unit_id} (scoring.ts:72, 538); Acrobatic Escape likewise
- **perGame:** 0 in 24 games (the lists drawn had no such unit).
- **optionsPerDecision:** 2.
- **cover:** List it: the before/after unit cards tell it fully. But with these lists there will be no lessons. Say so, and keep today's expert unless the 'what's missing' run finds cases.

### Ending the Command phase

- **engineActions:** END_COMMAND
- **perGame:** 5.0 per side.
- **optionsPerDecision:** 5.8 actions at the first visit (max 15), only END 0 of 240.
- **cover:** YES, as the 'do nothing more' option in every list.

## The list of moves

WHAT A MOVE IS
One step at a time, the way the engine asks. After each step the list is made anew.

COMMAND PHASE LIST (from look.offers, one option for each)
- Every REPLACE_SECONDARY_MISSION index.
- Every SELECT_COMBAT_DOCTRINE key.
- CALL_WAAAGH, PLANT_WAAAGH_BANNER, every USE_UNLEASH_THE_LIONS unit.
- Every USE_STRATAGEM (Insane Bravery) unit.
- 'Go on': take the open battle-shock tests, or END_COMMAND if none are open.
- The tests themselves are not scored. Code takes them after the model answered 'no Insane Bravery', because END_COMMAND takes the remaining tests anyway.
- Size: mean 5.8, max 15 as offered. With the correct swap rule (any active card) it stays under about 20.
- Order matters: doctrine and war cry belong to the START of the Command phase, and the swap to its END in the published rule. Swap against END_COMMAND should therefore be the last decision.

QUESTIONS
- Every legal answer the question offers: all objectives, all units, every stratagem x target x secondary target x variant, and 'no'.
- The largest list seen was 48, so no grid is needed. Lift the cut of 6 secondary targets (experts/stratagems.ts windowOptions) for this model.

END OF TURN LIST
- A whole plan per option: for each card that scores now {score, hold}, for each other card {keep, discard}.
- That is 2^n: 4 to 8 plans for the usual 2 or 3 cards, 512 for the largest hand seen (9).
- The smaller form is step by step {hold i, discard i, END}, as the engine offers it: mean 4.5, max 11. I recommend this one. It is small, complete, and needs no cap.
- 'Discard a card that scores now' is legal in the engine but not by the published order (score first, then discard). Leave it out of the list on rule grounds, once the engine refuses it.

WHAT TODAY'S LIST MISSES
- SELECT_COMBAT_DOCTRINE, SKIP_COMBAT_DOCTRINE, USE_UNLEASH_THE_LIONS and USE_HOWLING_ONSLAUGHT (silent 'default: break' in start()).
- HOLD_SECONDARY (endOfTurn()).
- The swap of an older card.
- Stratagem targets beyond the 6th.
- Guards, condemn, relic set-up, and any subset of card-action targets except 'all' or '1'.
- Waiting with the war cry is listed but was never chosen.

RANDOM LEGAL MOVES
- These lists are complete, so 'random' is a uniform draw from them, added to what the model and today's expert like best.
- With a mean list of 4 to 6, play out ALL options when there are 8 or fewer. Otherwise take the best 3 by today's rank and 3 at random.

WHAT A STRONG PLAYER WEIGHS
- In the list: use the CP or save it, when to call the Waaagh!, which unit must not be shocked because it holds an objective, whether a card is still reachable, whether to hold a card for a bigger score next turn.
- Not in the list: the card still to be drawn (hidden, correctly).
- Only partly visible: what the CP will buy later in the turn.

HOW THE ENGINE CHECKS
- look.rules.rehearse([action]) on the redacted copy (new-ai/src/rules.ts:34); an option that is refused is dropped and logged.
- Add a test that every action in look.offers becomes an option or is on a written list of left-out types, so nothing is dropped silently again.

## The card of a move

RULE KEPT: only numbers of the approved sections 1 to 5, and the move card as agreed in the section 'Command, shooting and fight models' (.llm/new-ai-phase-models.md).

ACTING UNIT
- Unit moves (Insane Bravery, stratagem on a unit, Unleash the Lions, beacon unit, leaving the table): the unit's own card (section 1), before and after.
- Moves of the whole army or about a card: no unit. Zero unit row, plus 'hasUnit = 0'. movement.py and the net must accept a zero row (they do not today).

TARGET
- An enemy or own target unit: its unit card before and after, plus the pair card between them (section 2).
- An objective (Tempting Target): that objective's goal/claim card (section 3).
- No target: zero rows plus 'hasTarget = 0'.
- Several targets (condemn, guards, multi card action): mean and sum over the targets, plus the count.

BEFORE / AFTER
- Before is the world now. After is as expected, without rolling dice.
- Insane Bravery: 'shocked' = 0 (before: the chance of failing). Going on without it: shocked = the chance of failing.
- War cry: the units' 'riled' flag.
- Leaving the table: where = reserves.
- Doctrine: 'what it may still do afterwards' (section 5), see below.

EXACT NUMBERS OF THE MOVE
1. Kind, one of: go on/end, pass the test automatically, call (once a battle), doctrine, swap a card, discard a card, hold a card, pick a unit, pick an objective, stratagem, leave the table. This is the agreed 'kind of action'.
2. hasUnit, hasTarget, number of targets.
3. Cost or pay: change in Command Points (-1, 0, +1) and points now (VP / 5). Points now come from pending_score_vp and obey the cap.
4. 'May still do afterwards' (section 5), as the share of my points on the table that may shoot after advancing, charge after advancing, shoot after falling back, charge after falling back; before and after. This tells the three doctrines apart without a name.
5. The share of my units (by points) whose unit card changes, for calls that touch the whole army.

HOW A MISSION CARD IS TOLD, WITHOUT ANY NEW NUMBER
- As the change (after minus before) of numbers the position already has (section 4, cards/build.ts battleCard): group 'secondary' flag <id> (I hold this card: -1 when discarded, swapped or scored) and <id>_vp, battle.myCp, battle.myCardCount, battle.myVp.
- Swap: old card -1, CP -1, card count unchanged. The new card is unknown and never peeked at.
- Hold: the card stays, VP 0 now. Score: VP up, card gone.
- Primary progress: the change of the primary marks in the same battle card.
- 'Hold' and 'end' differ only by kind plus VP, which is right.
- Report this under 'Different': it is the battle card shown before and after, as units are. The approved text names unit cards only, so confirm with the user that the battle card may be shown before/after too. (Answered 2027-01-01: the user allowed 27 numbers for the COMMAND model only, `battle.myCp`, `battle.myCardCount` and `secondary.<id>` for 25 cards; the agreement, addition 6. `ActCard.battle` is the list of names; shooting, fight and charge have none.)

WOULD BE NEW POSITION INPUT (forbidden without approval)
- Which unit carries the beacon, guards, is condemned or marked.
- The doctrine in force.
- Whether the bonus CP was already gained this round; whether the one swap was used.
- How many or which cards are left in the deck.
- Correct <id>_vp for the cards where it is always 0 today.
- Which objective is the tempting target. The input 'wanted' exists and is approved, but it is always 0 through a bug: cards/build.ts:371 and judge/cards.ts:52 read objective_id, the engine writes tempting_target_id (missions/secondary/interactions.ts:100).

FORBIDDEN AS INPUT
- bonus, prices.command(), cardHope, FRESH, cardValue as a worth, any leaning.
- The judge's estimate (the user approved it for movement only).

## Teacher

WHEN TO ASK
- Once per kind and turn: the first visit of the Command phase, the first visit of the SCORING phase, and each question.
- Always for war cry, doctrine, beacon and tempting target, because they are rare. A share of about 0.3 for swap, turn end and stratagem windows.
- Per side and game there are about 17 covered decisions: 5 swap, 5 turn end, 1.8 Insane Bravery, 1.6 doctrine, 0.5 war cry or Waaagh!, 0.7 beacon, 0.6 target, 4.5 windows (some overlap in time).

HOW TO PLAY A MOVE OUT
- imagineTurn from the redacted state, same dice for every option (SameDice), turns = 2: to the end of the enemy's next turn.
- 'first' is only the step itself; the rest of the phase is played by the normal expert. Value = win chance of general-judge-3 mixed with the hand judge, as for charge.
- Give every option the same number of throws. Values are mean win chance minus that of the other options.

MUST BE FIXED FIRST: THE IMAGINED DECK
- position.ts sorts both decks alphabetically and removes the deck dice (hidden information, correct), but imagineTurn does not shuffle them again.
- I ran it: 8 positions, 3 different dice each. In all 8 the enemy drew the same two cards every time, the alphabetically first ones that may be drawn.
- So every imagined enemy turn gets the same wrong cards. Shuffle both decks with the play-out's dice at the start of imagineTurn.
- This changes the AI's thinking in all phases, so it needs its own match and the builder of shared code.

HORIZON
- Command-phase moves fit in the agreed two turns.
- A card kept, held or discarded at the turn's end pays off in MY NEXT turn, which lies beyond it. Only the judge at the end can value it. The general judge sees which cards I hold and my CP; the hand judge counts my cards only in my own turn.
- A third turn would be a change of the method: ask, do not just do it.

MEASURED: 17 decisions, 6 games (seeds 17030100-17030105), 2 throws per option, judge mix:0.5
- Spread best minus worst in win chance. Command phase (7 decisions): 0.048 after my turn, 0.094 after two turns, 0.130 after three. Turn end (10 decisions): 0.026 / 0.055 / 0.063.
- Tied within 0.002 after two turns: 1 of 7 and 0 of 10.
- Much of this is noise. Two throws often disagree (Insane Bravery +0.233 and -0.044 in the same decision). Discards that lose no points mostly differ by 0.001 to 0.03; throwing away or holding a scoring card costs 0.02 to 0.07.
- So command needs more throws than charge: start with 6 per option, and measure with the trial seeds how many are needed.

COST (machine shared with others)
- 2.85 s CPU per three-turn play-out, so by proportion about 1.9 s for two turns (not timed alone). One decision with 4 options and 6 throws is about 45 s CPU.
- Per game with 30% of swap, end and window decisions plus all rare ones: about 15 decisions for both sides, about 11 minutes CPU. 1,000 games is about 190 CPU hours, about 2 days on 4 free cores.
- Trim by halving: play half the throws, then drop the worse half of the options.

TIES
- movement.py drops decisions whose play-outs are all tied; keep that. The second position bought by identical effects (two stratagems that do the same) must not be counted as an error.

## Not covered

- Guards (Burden of Trust), condemn (Punishment) and relic set-up: legal and real, but never offered as actions or questions; the game's automatic pick stands in version 1 (guards prompt open in 41 of 240 Command turns).
- Command Re-roll on battle-shock: not allowed by the published rule, so no lesson.
- Order of battle-shock tests, and which model is removed for coherency: no real choice.
- Leaving the table at the turn's end, Acrobatic Escape, Waaagh! banner: 0 cases in 24 games, so no lessons and no evidence.
- Stratagems whose effect leaves no trace on an approved card: the model sees only kind, unit and cost, so two of them look the same.
- Actions taken in the Shooting phase (Cleanse, Plunder and so on) belong to the shooting model, not here.
- Mission cards played by the opponent, or the enemy's hand: hidden, only their number is known.
- Not checked by me: whether the 15 VP secondary cap of the engine is exactly per battle round; enhancement and detachment texts; Waaagh!/war cry timing text on the datasheets; From Golden Light and Guerrilla Tactics texts (not found in the pages I searched).

## Rules checked

- 15.02 Command Re-roll: only advance, charge, damage, hazard, hit, save, wound rolls and rolls for the number of attacks. Source: wahapedia 11e core rules. Web engine DISAGREES: it offers the re-roll on a failed battle-shock test (phases/command/battle-shock.ts about 135-165). Fix before collecting lessons.
- 15.04 Insane Bravery: battle-shock step, just before the roll, the test is passed automatically, once per battle; 01.07 a battle-shocked unit cannot be the target of stratagems. Core rules. Engine agrees.
- 01.07 and 08.03 battle-shock: no objective control, no stratagems, cannot start or complete actions; test when shocked or at or below half strength; a pass recovers it. Core rules. Engine agrees.
- Tactical missions: draw two secondary cards at the start of your Command phase, no hand limit, unscored cards stay. Warhammer Event Companion on wahapedia. Engine agrees.
- Swap: ONCE PER BATTLE, at the END of your Command phase, 1 CP, discard ONE OF YOUR ACTIVE cards and draw a new one. Event Companion. Web engine DISAGREES: every Command phase, at any time in it, only the newly drawn cards are offered, and the old card goes back into the deck. Measured: 4 of 48 sides swapped more than once.
- End of turn: first each card that is met may be scored (may, so holding is legal) and is then discarded; after that you may discard one or more cards in your own turn for 1 CP. Event Companion. Web engine PARTLY DISAGREES: it lets you discard a card before its points are booked, and the points are lost (seen in rehearsal).
- At most 1 extra Command Point per battle round (besides the normal one). Core rules. Engine agrees: bonus_cp_gained_this_round in missions/secondary/deck.ts.
- Secondary points: at most 45 in all and 15 per battle round. Event Companion. Engine has a 15 cap that resets at the player's own turn start (missions/secondary/events.ts:23). Possibly a small difference; not fully checked.
- Beacon lost: the card cannot be scored any more, and may be discarded for the CP (Companion FAQ). Burden of Trust: for each objective you may select one unit to guard it. Punishment: the player selects the units. Engine: picks itself unless RESOLVE_GUARDS or RESOLVE_CONDEMN is sent.
- Combat Doctrines: at the start of your Command phase select one; assault = may charge after advancing, devastator = ranged attacks have [ASSAULT], tactical = may shoot and charge after falling back; each once per battle, until your next Command phase. Wahapedia 11e Space Marines page. Engine agrees on effects and count (codex/astartes/doctrines.ts). FAQ: Strategic Acumen does not use up that selection.
- Waaagh!: riled up = 5+ invulnerable save, ranged attacks [ASSAULT], may charge after advancing. Wahapedia 11e Orks page. Engine sets the same unit flags (codex/orks/army-rules.ts:244-246).
- Unleash the Lions: 1 CP, your Command phase, a Terminator unit with 2+ models splits into one-model units. Wahapedia 11e Adeptus Custodes page. The phase and CP agree with the engine; I did not test the split itself.

## Risks

- Step 1 found no proven room for command: 51.0% wins (46.9 to 55.1), 292 games. That test was for 'more ideas and thinking of this kind', not for the bugs below. A well built model may still fail the match check.
- The points-losing discard (up to about 3.9 VP per side and game) must be fixed on its own first and measured on its own. Otherwise the model gets the credit for a bug fix. The fix also changes the player version everybody compares with.
- The alphabetical deck in imagined turns affects every phase model's lessons so far, including charge, shooting and fight running now. Tell the main agent before more lessons are made.
- Repairing 'wanted' (tempting target) or the missing <id>_vp numbers changes position inputs that the trained nets have only seen as 0. Do it only together with a retraining, or keep the old reading for old weights files. Needs the user's word.
- Turn-end choices pay off after the agreed horizon, so the lesson is as good as the judge's view of cards and CP. If the exam shows the model cannot learn them, report that; do not lengthen the horizon without asking.
- High noise: with 2 throws the sign often flips, so lessons cost more than for movement or charge.
- Doctrine lessons are empty until experts/movement.ts doing() knows doctrines. That also touches the movement, shooting and charge move cards.
- Rare kinds (war cry 0.35, Waaagh! 0.15, doctrine only for Marines) may have too few lessons; report the results per kind.
- The zero unit row for card moves may pull the shared unit weights; check the exam separately for unit moves and card moves.
- My counts come from games with the hand judge and quick movement and from three factions (17 Ork, 16 Custodes, 15 Marine sides). The teacher's playout numbers are 17 decisions only.

## Recommendation

ORDER OF WORK (paths are under /home/user/warhammer-40k-godot/web/packages)

A. REPAIRS FIRST, each as its own change with a test and its own short match. The engine is a port with Godot goldens, so tell the main agent before changing it.
1. new-ai/src/experts/command.ts:126. Never discard a card with pending_score_vp > 0 (the raw card in world.cards[seat] has it). Small and safe.
2. new-ai/src/imagine.ts. Shuffle both secondary decks with the play-out's dice at the start. Test: two dice numbers give different draws, the same number gives the same draw, hidden.test.ts still passes.
3. new-ai/src/experts/movement.ts:150 doing(). Also ask for the active doctrine (engine/src/codex/astartes/common.ts:435 activeDoctrines), so advance and charge, and fall back and shoot, are really used.
4. Engine rules: no Command Re-roll on battle-shock; swap once per battle, any active card, at the end of the phase; no discard before the score is booked.
5. Ask the user: may 'wanted' and the missing <id>_vp be repaired (a position number that was always 0)? May the battle card be shown before and after, as units are? (Answered 2027-01-01: the user allowed 27 numbers for the COMMAND model only, `battle.myCp`, `battle.myCardCount` and `secondary.<id>` for 25 cards; the agreement, addition 6. `ActCard.battle` is the list of names; shooting, fight and charge have none.)

B. SHARED CODE (builder of shared code)
6. new src/models/deed.ts, next to general-movement.ts:25 GeneralReader.
   - DeedReader.read({unit?, unitAfter?, target?, targetAfter?, objective?, battleAfter?, kind, cp, vp, may}) gives the cards listed under moveCard.
   - createDeedModel(weights) scores a list. Used by command, shooting and fight; each has its own weights file and its own kinds.
   - Net: position 32 numbers + unit (before, after, difference) + target (before, after, difference) + pair + battle card difference + kind, costs and 'may'. Zero rows allowed.
7. scripts/moves.ts. Let Tried (line 63) store kind, actions, unit, target, cp and vp. scripts/deal-moves.ts replays the game, rehearses the action and writes the cards. training/movement.py accepts zero unit rows and the target and battle parts.
8. scripts/match.ts version(): option +command:<weights>[:<keep>].

C. COMMAND MODEL
9. src/experts/command.ts. export createCommandExpert({model, keep = 3}); commandExpert stays as it is, without a model.
   - commandIdeas(look): Command phase list from look.offers.
   - endIdeas(look): hold, discard, END.
   - questionIdeas(look, d): beacon, target, every stratagem window answer.
   - Each idea has actions, kind, unit, target, cp, vp. The model ranks them; the best 'keep' plus 'go on' go to the judge with bonus 0. The leaning is switched off with withoutNudges(..., 'command').
   - Any offered type without a kind is logged and counted, never dropped silently.
10. scripts/moves.ts: considerCommand behind --command. All options when there are 8 or fewer, otherwise 3 best + 3 random. 6 throws, turns = 2, rare kinds always.
11. test/general-command.test.ts. Every offer becomes an idea; every idea passes the engine; the card has the agreed length; no names and no hidden cards (shuffling the real deck changes no number); web and training give the same score; the wide and game tests stay green.
12. Weights: new-ai/weights/general-command-1.json.

D. BEFORE TRAINING
Write down lessons, exam and match numbers first, seeds co?-* from 25,000,000. Then run 'what's missing': how many real decisions have all their options in the list, and how often two different moves get the same card. Suggested target: every offer covered except the kinds named in notCovered.

E. REPORT
Results per kind (turn end, swap, Insane Bravery, doctrine, war cry, questions), points and wins, against the player version WITH the repairs of part A. If it does not win more, say so and stop.

WHAT I RAN (scratch only, no repository file changed by me)
/tmp/claude-0/s/470026211756/scratchpad/command-plan/ holds
- count.ts, an.py, an2.py, an3.py: 24 games, all finished, no errors, about 16 s CPU each.
- teach.ts, an4.py: 17 decisions played out.
- lose.ts: lost points, deck draws and shock rehearsals in 3 whole games and part of a fourth; my time limit stopped it.
