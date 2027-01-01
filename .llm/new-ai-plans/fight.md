# Plan for the fight model

Written 2027-01-01 by the study before the building. The faults it lists in the rules and the AI have been repaired since (1.249.1 and the rule repairs merged at 18:30 UTC); numbers about fights and play-outs are from before.

## Decisions


### READ FIRST: blocking bug. Today's AI does not strike in melee, and its [EXTRA ATTACKS] weapons are in the plan twice

- **engineActions:** ASSIGN_ATTACKS {unit_id, target_id, weapon_id, attacking_models}, then CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE
- **perGame:** RUN, seeds 17020000-17020003, 4 whole games, same seeds both ways. Today's expert: 62 activations, 61 of them rolled NO dice, 2 wounds lost in all the Fight phases together. The same expert with models named by index: 47 activations, 0 without dice, 60 weapon hit rolls, 120 wounds lost. Engine log for each dead strike: 'No valid attacking models (0/1 in engagement range)'.
- **optionsPerDecision:** Cause 1: web/packages/new-ai/src/experts/fight.ts:189 sends model IDs ('m1'). The check validateAssignAttacks (engine phases/fight/validate.ts:142-155) accepts an id OR an index. The dice step meleeWeaponSwingers (engine attack/melee.ts:86) only compares with the INDEX ('0'), so nobody swings. Attacks the engine adds itself (extra attacks) did roll; that is the little damage seen. Cause 2, seen once cause 1 is fixed: the expert sends weapon NAMES, while autoInjectExtraAttacksForUnit (flow.ts, called at :644) compares with generateWeaponId(name,type). It finds the extra weapons 'missing' and adds them again. I saw one unit with two [EXTRA ATTACKS] weapons resolve 5 weapons instead of 3. With generateWeaponId(name,'Melee') as weapon_id it was 3 and the log said 'already assigned, skipping'.
- **cover:** No model can learn to fight until this is fixed. It also touches earlier results, which whoever runs the plan must hear before more training: the step 1 finding for the fight (48.0% over 324 games, 'no proven room') was played with strikes that do nothing. Every play-out used to teach movement or charge, and every practice game behind the judges, went through the same expert. I read only the current code for that; I did not replay those runs. The shipped web game uses the same package, so its AI should have the same bug, but I did not check it in the browser. Stop and ask the user whether step 1 for the fight (and the charge lessons) is to be repeated.

### Pile in, one decision per unit

- **engineActions:** PILE_IN {unit_id, movements:{index or 'unit:index':{x,y}}, rotations}, END_PILE_IN
- **perGame:** With strikes that work: 9.0 units per game and side (217 units, 12 games, seeds 17020000-17020011; the last 6 with createChargeExpert({everyone:true})). 125 of 217 (58%) have every model in base contact and may not move. Random drawing found a legal move for 67 of 217 = 2.8 real choices per game and side.
- **optionsPerDecision:** Today's list: no option for the unit 17 (8%), only 'stands' 158 (73%), 'stands' plus one layout 42 (19%). The listed moves (pile-in or overrun) were 44 in all. Of the units where random drawing found a legal move, today lists none for 23 (21 engaged, 2 not). Drawing 24 times gave about 10 clearly different layouts per movable engaged unit. Engaged models among 80 movable engaged units: 204 before, 221 with today's layout, 229 with the best random one. Random moves touched a NEW enemy unit for 20 units and got onto an objective for 8. By situation: 94% engaged already, 2% engaging, 3% near nothing but an objective.
- **cover:** Yes. These are moves of 3 inches and the cards fit. Main gap in today's list: a model that cannot reach engagement never moves, and there is at most one layout.

### Who fights next

- **engineActions:** SELECT_FIGHTER {unit_id}; END_FIGHT when nobody is left (single option)
- **perGame:** 7.4 per game and side (178, 12 games); 57% in the own turn, 43% in the enemy's; 39% in the Fights First step. Real choice (more than one candidate): 2.3 per game and side (55).
- **optionsPerDecision:** 1 candidate 69%, 2 26%, 3 4%, 4 1%. When there was a choice, in 67% of cases an engaged enemy still had to fight.
- **cover:** Yes, but expect little from it: in 11 of 13 play-out tests all candidates gave exactly the same result in both throws. With the same dice per unit and target, order only shows when somebody dies or is weakened before striking. Teach it only when an enemy that has not fought is engaged with one of the candidates.

### Whom each model strikes, with which weapon

- **engineActions:** ASSIGN_ATTACKS (one per weapon and target) + CONFIRM_AND_RESOLVE_ATTACKS; offers ASSIGN_ATTACKS_UI, SKIP_UNIT, CANCEL_FIGHTER_SELECTION
- **perGame:** 7.5 activations per game and side (180, 12 games). With more than one way to strike: 1.2 per game and side (29).
- **optionsPerDecision:** Ways when models with the same weapons and the same enemies in reach are treated alike: 1 in 84%, 2 in 10%, 3 in 4%, 4 in 2%, at most 12. Counting every model apart the largest case was 72. Today lists one plan per engaged enemy: 1 plan 78%, 2 11%, 3 3%, none 8%. 24 activations had a model that can reach several enemies, 6 a model with several main weapons.
- **cover:** Yes. Rare, but the one with the largest effect: average spread between today's plans 0.03 win chance, and only 2 of 11 tests were ties in every throw (after the bug fix). 'Strikes nobody' must leave the list when somebody can be struck.

### Overrun: an extra pile-in before striking (12.06)

- **engineActions:** PILE_IN while an active fighter is set, offered next to ASSIGN_ATTACKS_UI
- **perGame:** 0.8 per game and side (19 in 12 games).
- **optionsPerDecision:** In 7 of the 19 the unit was already engaged. Today's expert only considers the extra move when it can strike nobody (fight.ts, 'out.length === 0'), so all 7 were never looked at.
- **cover:** Yes, with the same list as the pile-in. 'No extra pile-in' is the move 'stands'.

### Consolidate, one decision per unit

- **engineActions:** CONSOLIDATE {unit_id, chosen_mode, chosen_objective, movements}, END_CONSOLIDATION
- **perGame:** 6.8 units per game and side (164, 12 games). 71% ongoing, 24% objective, 4% engaging, 1% nothing near. 77 (47%) cannot move at all.
- **optionsPerDecision:** Today: only 'stands' 57%, one move 38%, two 5%. In objective mode always 1 (30 units) or 2 (9 units) moves. 36 units (1.5 per game and side) had a legal random move towards an enemy. For 4 of the 29 ongoing ones today lists none; in the 7 engaging cases today has one, random found about 14 different ones. I did not draw random moves for objective mode.
- **cover:** Yes. Objectives, tying up a fresh enemy unit, and not starting a fight are decided here.

### Epic Challenge (1 command point)

- **engineActions:** USE_EPIC_CHALLENGE / DECLINE_EPIC_CHALLENGE, question 'epic_challenge'
- **perGame:** 1.25 per game and side (30, 12 games).
- **optionsPerDecision:** Always 2. Used 0 times in these 12 games with working strikes. In 27 of 30 no enemy it faced had an attached leader.
- **cover:** Yes, as 2 moves (use, decline), but only when the precision could matter: an engaged enemy unit contains a CHARACTER model as well as others. Otherwise list only 'decline' (the rule then buys nothing).

### Counteroffensive (2 command points)

- **engineActions:** USE_COUNTER_OFFENSIVE {unit_id} / DECLINE_COUNTER_OFFENSIVE, question 'counter_offensive'
- **perGame:** 1.04 per game and side (25, 12 games), always in the enemy's turn. Used 3 times, all in the Fights First step.
- **optionsPerDecision:** 2 options 56%, 3 40%, 6 4%. 20 in the Fights First step, 5 in the Remaining step.
- **cover:** Yes: decline, or one move per eligible unit.

### Everything else that comes up in the phase

- **engineActions:** Stratagem windows, saves, CONTINUE_TO_*, USE_FIGHT_REROLL, SWEEPING_ADVANCE, ACROBATIC_ESCAPE
- **perGame:** Stratagem windows 7.3, saves 6.7, command re-roll offered 8.8 times (at 211 pauses after hits or wounds), Sweeping Advance 2 times in 12 games; Acrobatic Escape never seen.
- **optionsPerDecision:** Windows 2 to 7 options (59% two). Saves: 1 option. Re-roll: today never used, because the expert simply carries on. Sweeping Advance: only 'decline' is listed.
- **cover:** Not in the first model: see notCovered.

## The list of moves

CHECK FOR ALL OF THEM: look.rules.rehearse([action]) (src/rules.ts) runs the real engine on a copy. Keep a move only if it passes. The engine is laxer than the published rules in places (see rulesChecked), so the list must also check those itself, otherwise random drawing finds 'moves' no player may make.

1. PILE IN, OVERRUN, CONSOLIDATE TOWARDS AN ENEMY. New exported function, like landIdeas in src/experts/charge.ts:
fightIdeas(look, b, step: 'PILE_IN'|'OVERRUN'|'CONSOLIDATE', any?: {count, random}) returns {at, kind, can, option}[], deduplicated on an 8 px grid.
Fair grid per unit:
 a) 'stands' always.
 b) Target sets. Engaged: fixed (every enemy it is engaged with). Not engaged: each single enemy in range (5" pile-in, 3" consolidation) and all of them. Today the engine takes ALL enemies within range as targets, so a smaller choice only passes when it also suits all of them: run, 8 of 15 such consolidations were refused. Seen once per step in 12 games, so low priority.
 c) Per set the 9 leans of place.closeIn (src/placement/index.ts: none plus 8 directions; today 1, or 5 when asked for more).
 d) Each of these with two treatments of models that cannot become engaged: stay (today), or go up to 3" closer (missing today). The second kind aimed (i) straight at the enemy, (ii) at the nearest objective as far as 'closer to the closest enemy' allows, (iii) wide, to reach another enemy unit.
 e) 'As few as possible' (only models not yet engaged) and 'as many as possible'.
About 20 to 50 tries, leaving 1 to 15 different ones. Today misses: back models coming up, other sides of the enemy, touching or deliberately not touching a second enemy, moves towards an objective while engaged, extra pile-ins of an engaged overrun unit.
Limit: read the unit's real limit (some codex rule lowers 3" to 1": hook fight_move_cap, engine phases/fight/validate.ts:275). My random moves were refused 31 times for that reason; closeIn is always called with 3.

2. CONSOLIDATE TO AN OBJECTIVE (24% of consolidations): for each objective within 3", a grid of end points for the unit in the circle, each model in range if it can, else closer, unit unengaged at the end. Keep today's toObjective as one of them.

3. RANDOM LEGAL MOVES (tried out in my script's draw()): take the models in random order; each stays with 15% chance; skip those in base contact; draw 40 points within the limit plus random points touching enemy models near by; keep a point only if it is closer to the closest target, keeps THIS model engaged with every unit it was engaged with, passes Ground.free and Ground.leg, and if any kept point is engaged choose only among those. Then coherent() and 'ends engaged'. Result over 12 games: of 1,751 drawn moves (1,018+46+524+116 legal, 47 refused) 97% passed the engine; all refusals were the 1" limit or the target-set point above. This is the source for the 'what is missing' check.

4. STRIKE. Group able models by (unit part, melee weapons, enemies THIS model is engaged with). Per group: one main weapon x one target; all extra-attack weapons are added. Full product when 24 plans or fewer: that covered every case but none exceeded 12 in 180 activations. Above that: all on one enemy, for each enemy and weapon, plus half splits, plus 8 random ones. Splits within a group: also halves and 'one model on the other target'. Random legal: every model draws weapon and target by itself. Send attacking_models as INDEX strings and weapon_id as generateWeaponId(name,'Melee'). Never list SKIP_UNIT when anything can be struck.
Not playable today: splitting ONE weapon's attacks between two targets (04.03); the engine refused all 33 tries.

5. WHO FIGHTS NEXT: one move per SELECT_FIGHTER offer, complete by itself.
6. EPIC CHALLENGE: use / decline. COUNTEROFFENSIVE: decline, or one per eligible unit in the question. Complete by themselves.

SIZE: 1 to 15 per decision in practice, far smaller than movement. Scoring time is no concern.

## The card of a move

THE POSITION: the same cards as today, nothing added. Two kinds of move card are needed.

A) PILE IN, OVERRUN, CONSOLIDATE: use GeneralReader.read(at, kind, flying, can) unchanged (src/models/general-movement.ts). kind = NORMAL if any model moves, STAY if none; flying = false; can = {guns:'none', charge:false}. Acting unit = the moving unit; before = its card now (group 1), after = its card with every model at its new spot, including all distance, pair and objective numbers (groups 1, 3, 4); then the move numbers (group 5). There is no target number: which enemies are touched shows in near/engaged won and lost and in the after card. No weights from the movement model are shared: one network, one file for the fight.

B) STRIKE, WHO FIGHTS NEXT, EPIC CHALLENGE, COUNTEROFFENSIVE. Nobody moves, so movement's card shows nothing. Numbers, all of groups the agreement allows for new kinds of move:
1. Kind of action, one of: piles in / overruns / consolidates / stands / fights next / strikes / uses Epic Challenge / uses Counteroffensive / declines (group 5).
2. Pays: command points /3 (group 5, 'cost').
3. Acting unit's card before and after (group 1). For a strike, after = with 'has fought' set. It is NOT weakened by the blow back; that would be a judgement of what follows.
4. Target's card before and after (group 1). After = as expected: wounds left = now minus the expected damage of exactly these blows (facts/attack.ts damageOf, the published arithmetic), models left and points scaled accordingly. Chance to be wiped out only if the existing card already holds such a number.
5. Pair card between actor and target, before and after (group 3).
6. Share of the unit's models that strike, and expected damage in wounds and as a share of the target (groups 2 and 5: 'what it does').
SEVERAL TARGETS: run the target part through the same small network for each target and add the results (as the cards of several foes are already added). Order of targets then does not matter. NO TARGET (decline): zeros.
WHO FIGHTS NEXT: actor = the candidate; targets = every enemy it is engaged with, before = after (nothing has been struck yet). Do not put 'the plan it would choose afterwards' in: that is today's expert.
COUNTEROFFENSIVE: like 'fights next' plus 2 points. EPIC CHALLENGE: like 'fights next' plus 1 point; that the blows gain [PRECISION] is told by the kind.
WHEN IT IS DECLINED the acting unit is the one the question names; for Counteroffensive there is none, so zeros.
One network for A and B: A leaves the target part at zero, B leaves the movement numbers (kinds, inches, across, forward, won/lost) at zero.

NEW POSITION INPUTS, FORBIDDEN WITHOUT THE USER: which step of the Fight phase it is (pile in, Fights First, remaining, consolidate), who picks next, which enemies still wait their turn as a list. The cards already carry has fought, charged, Fights First now and the phase. The step shows through the kind of action.
MUST STAY OUT: urgency(), epic() and counter() gains, the '+0.0005 / 0.002 x reach' bonus, Prices, the judge's estimate.
TO PUT TO THE USER UNDER 'Different': kinds, command points, the target's card after as expected.

## Teacher

WHEN TO ASK. Only where there are at least 2 legal moves and the battle is open (win estimate 0.04 to 0.96, as considerCharge does). Per game and side that is about 2.8 pile-ins, 1.5 consolidations towards an enemy plus 1.6 to an objective, 2.3 orders, 1.2 strikes, 1.0 Counteroffensives, and Epic Challenge only when it can matter. That makes about 20 per game for both sides, before sampling. In BOTH players' turns. Take every strike, every movable pile-in and every consolidation; sample orders (most are ties).

HOW TO PLAY OUT. imagineTurn(state, {data, dice, turns, first:{seat, step}, questions, brain}) as scripts/moves.ts playOut does, every move with the same dice. I checked that the first step really is taken: in 2 games and 47 situations (12 pile-in, 12 consolidation, 12 order, 11 strike) the wanted action was the first one played. For these four kinds it made no difference whether the open question was handed over. For Epic Challenge and Counteroffensive I always passed questions:[question] and recommend passing it always, as src/think.ts:50 does; scripts/moves.ts does not today.

LENGTH. The agreement says 'to the end of the enemy's next turn'. In my own turn that is turns = 2. In the ENEMY's turn (43% of orders, all Counteroffensives) the current turn is the enemy's, so turns = 2 ends with MY next turn; the enemy's next turn needs turns = 3. Store the values of every turn end and always learn from the LAST. scripts/deal-moves.ts and training/movement.py take index 1 and must take the last. This reading of the agreement should be confirmed with the user.

SAME DICE. src/same-dice.ts keys the strike's dice on the last ASSIGN_ATTACKS (unit + target), not on weapon or split. Same unit into the same target: same dice whatever the order, which is right. Another target: other dice, which is unavoidable. A split plan hangs on the last target named: sort the assignments in a fixed way so equal plans share dice. Measured noise of a difference between two strike plans with ONE throw: 0.22 win chance, against 0.03 average spread between plans. So strikes need many throws: start with 8 to 12, movement's 2 to 4 will not do. Noise for one throw elsewhere: pile-in 0.02, consolidation 0.07, order 0.03, Counteroffensive 0.02, Epic Challenge 0.04.

TIES (2 throws each, 57 decisions from 5 games, seeds 17020012-17020016, strikes working): identical in every throw for 11 of 13 orders, 2 of 11 strikes, 2 of 9 pile-ins, 2 of 10 consolidations, 0 of 6 Counteroffensives, 0 of 8 Epic Challenges (the points paid always show a little). training/movement.py drops decisions where everything ties; keep that, and report the share.

COST: 0.9 to 1.5 s per play-out on this busy machine (averages by kind, 2 or 3 turns mixed). A decision with 6 moves and 4 throws is about 30 s of one core; a strike with 3 plans and 12 throws about 45 s. At 20 decisions a game that is 10 to 15 minutes per practice game on one core, so sample. The dice settings are my proposal, not tested.

## Not covered

- Stratagem windows (7.3 per game and side), including the codex ones during the fight: they come up in every phase and belong to the stratagem decision of the shared code. Today's answer rates texts with hand-written words (experts/stratagems.ts windowOptions).
- Command Re-roll of a hit or wound die (offered 211 times in 12 games, never used today): a dice choice with its own options; list it under what is left out.
- Saves and damage allocation of the defender: one option today.
- Which CHARACTER model gets Epic Challenge: the rule lets the player choose one, the engine gives it to all without asking.
- Which leader a [PRECISION] weapon picks (precision_group_choice): left to the engine.
- Splitting one weapon's attacks between several targets (04.03): the engine has no action for it and refused it in all 33 tries.
- Sweeping Advance (2 offers in 12 games) and Acrobatic Escape (none seen): special moves, today only declined.
- CANCEL_FIGHTER_SELECTION: an undo button, not a move.
- Passing (12.04.01) and END_FIGHT: single option.
- The order in which units pile in and consolidate: the list takes the units as offered; a player may choose the order, and it can matter for space.
- NOT CHECKED BY ME: whether the best random pile-in beats the best listed one (that is the 'what is missing' check, for the builder after the bug fix); random moves for objective consolidations; aircraft in the fight; the AI in the browser game.

## Rules checked

- Source of all: the published core rules page, fetched as a whole and read word by word. 'RUN' = I tried it in the engine; 'READ' = compared with the code only.
- 12.01: you must fight with every unit that can; pile in and consolidate are optional. SKIP_UNIT for the active fighter: RUN, accepted 155 of 155 times although it could strike. Engine too lax; the list must leave it out.
- 12.02 / 12.07: active player makes all own moves first, then the opponent, one per unit. READ: engine agrees.
- 12.03 pile in: 3"; models in base contact stay; each moved model ends closer to the closest target 'and engaged with it if possible'; each model that started engaged with a unit must still be engaged with it; the unit ends engaged. RUN: a model that ends closer but not engaged though it could be was accepted 6 of 7 times (pile-in; the seventh broke coherency) and 4 of 4 (consolidation). A model that leaves a unit it was engaged with: accepted, 1 of 1 (consolidation). Engine too lax in both.
- 12.03 targets: an unengaged unit selects 'one or more' enemies within 5". READ: the engine takes all of them.
- 12.04 order: Fights First first, starting with the player whose turn it is, then alternating; then the rest, starting with the player who moved the sequence on. READ: engine agrees (rules/fight-sequencer.ts).
- 12.04.01 pass: only if all own eligible units are more than 5" from every enemy. READ: engine agrees.
- 12.05 with 04.01 and 04.02: each model selects one melee weapon; every target must be engaged with the model that has the weapon. RUN: a model engaged only with X was allowed to strike Y, 50 of 50 times. READ: the dice step does not check it either. Engine too lax; the list must use the enemies THIS model is engaged with.
- 04.03: a weapon's attacks may be divided over several targets. RUN: refused 33 of 33 times (one weapon per model). Engine too strict.
- Second rank: the engine lets a model fight that only touches a friend who touches an enemy (rules/fight.ts eligibleMeleeModelIndices). I found no such rule in the published 11th edition text. Rare: 2 models in the first 12 games, 0 in the second 12.
- 12.06 overrun: for a unit that is unengaged, or was unengaged at the start of the Fight step and became engaged since. One extra pile-in, then it fights. RUN: offered in both cases (19 offers, 7 while engaged). Engine agrees; the AI ignores the second case.
- 12.08 consolidate: Ongoing, else Engaging (select one or more enemies within 3", end engaged with all selected), else Objective (end unengaged and in range). RUN: 8 of 15 engaging moves aimed at one enemy of two were refused 'must be engaged with all selected units'. Engine too strict, because it selects all of them. READ: for Objective the engine does not check 'unengaged'; test/support/referee.ts does.
- 12.08: unfought enemies you end engaged with must then be selected to fight. READ: the engine looks for newly eligible units after every consolidation; agrees.
- 15.03 Epic Challenge (1 command point; the comment in experts/fight.ts says 15.04, which is another stratagem): 'select one CHARACTER model'. READ: the engine gives it to every CHARACTER part without asking.
- 15.12 Counteroffensive (2 command points): opponent's turn, after an enemy unit has fought; the unit gains Fights First and must be picked next. RUN: only asked in the enemy's turn. Agrees.
- 24.13 Fights First: only 'while every model in a unit has this ability'. READ: the engine counts an attached unit if ANY part has it. Possible deviation; attached units can share unit-wide abilities (19.04), so not settled.
- 24.11 Extra Attacks: used in addition to one other weapon. RUN: the engine adds them by itself, and adds them a second time when the AI names them by plain name (see the first decision).
- 03.01: turning a model costs no distance. READ: engine agrees.

## Risks

- The melee bug: 61 of 62 AI strikes rolled no dice. Everything trained or measured with this package so far saw almost no melee damage: step 1 for the fight, the lessons for charge and movement, the judges' practice games. Fixing it changes how the whole AI plays. Repeat step 1 for the fight, and ask the user what to do about the finished models before training on.
- Whether the fight has room is unknown now. 48.0% in step 1 says nothing about a fight that works. Few real choices remain per game, so a modest gain at best is likely.
- Few decisions have a choice: about 2.8 pile-ins, 2.3 orders, 1.2 strikes per game and side. Many practice games are needed for enough lessons, above all for strikes.
- Strike lessons are noisy: 0.22 per throw against an average spread of 0.03. Too few throws teach dice luck.
- Order lessons are mostly ties (11 of 13); without the restriction on when to ask, most of the computing time is wasted.
- After the fix the fight takes more time per game in steps, because every weapon pauses for hits and wounds (347 pauses in 12 games against 46 before): check play-out time and the action limit in imagineTurn (400 per turn).
- The engine accepts moves the published rules forbid. A random list without the extra checks would show 'better' moves that are illegal and make the list look worse than it is.
- turns = 3 for decisions in the enemy's turn needs a change in deal-moves.ts and movement.py; forgetting it mixes two horizons without any error.
- A network for both moves of 3" and strikes needs a new input part (target). createCrowd in src/cards/lanes.ts, the fast path, must get the same part or give the same numbers as the slow one.
- My counts come from 12 games per version and the tie and noise numbers from 57 decisions: good for the size of things, not for fine differences.

## Recommendation

ORDER OF WORK

0. SHARED CODE, FIRST, BEFORE ANY OTHER TRAINING.
 a) web/packages/new-ai/src/experts/fight.ts:189: attacking_models = String(index of the model in the unit), weapon_id = generateWeaponId(name,'Melee') (engine src/data/loadout/stamping.ts:44). A working version as a wrapper: /tmp/claude-0/s/470026211756/scratchpad/fight-study/fixed.ts.
 b) Also make the engine safe: meleeWeaponSwingers (engine src/attack/melee.ts:86) should understand ids, or validateAssignAttacks (phases/fight/validate.ts:142) should refuse them. Run the engine suite, including the Godot goldens, as this is copied code.
 c) New test in new-ai/test: play a game and fail if an AI strike ends with 'No valid attacking models' or if an [EXTRA ATTACKS] weapon is resolved twice. No existing test caught this. Script to start from: fight-study/swings.ts.
 d) The shipped web game gets a real player-facing fix: it needs its own changelog entry.
 e) Tell the user, and ask: repeat step 1 for the fight (scripts/match.ts +boost:fight), and what happens with the charge and movement lessons.
 Stop here until that is answered.

1. THE LIST: src/experts/fight.ts
 - export fightIdeas(look, b, step, any?) for pile-in, overrun and consolidation; strikeIdeas(look, b, any?) for strikes. Groups, grids and random drawing as in 'moves'.
 - src/placement/index.ts: closeIn gets the real limit of the unit, an option to bring up models that cannot engage, and a random variant (as charge(..., more.any) has). Export 'ground' and 'touching' use as needed.
 - Rule checks the engine lacks, in one helper: every model still engaged with its enemies, engaged if possible, objective ends unengaged, each model only strikes what it is engaged with.
 - Offer the overrun pile-in also when the unit can already strike. Drop SKIP_UNIT when it can strike.

2. THE MODEL IN PLAY: createFightExpert({model, keep = 3, everyone}) after the pattern of createChargeExpert in src/experts/charge.ts. Model scores all moves, best 'keep' go to the judge, 'stands'/'decline' stays as a fallback. With a model, no urgency(), epic(), counter() gains or closing() bonus; withoutNudges(table,'fight') for the learned leanings. scripts/match.ts: '+fight:<weights>[:<keep>]'.

3. THE CARD: src/models/general-action.ts (shared with shooting and command): kinds, command points, target cards before/after, pair card before/after, targets added up; the head takes the movement part and the action part. Same in src/cards/lanes.ts and training/cards.py, with a test that the slow and fast paths and Python give the same numbers.

4. LESSONS: considerFight in scripts/moves.ts beside considerCharge; Tried gets action, targets and expected damage. Seeds fi?-* from 23,000,000 as agreed. Ask as described in 'teacher', pass questions always, turns 2 in the own turn and 3 in the enemy's, 8 to 12 throws for strikes. scripts/deal-moves.ts and training/movement.py learn from the last turn end.

5. 'WHAT IS MISSING' CHECK BEFORE TRAINING, separately for pile-in, consolidation and strikes: random legal against listed, 4 throws each (more for strikes), chosen on half, measured on the other half. If random wins, mend the list first.

6. TRAIN, then the three agreed checks. Tests: test/general-fight.test.ts with (a) every listed move passes rehearse and the extra rule checks, (b) the expert follows a stand-in model, (c) the trained weights beat today's choice on unseen positions. If check 3 fails: report it and stop.

Measuring scripts, all in /tmp/claude-0/s/470026211756/scratchpad/fight-study/: count.ts (FIX=1 uses fixed.ts), sum.py (tables), swings.ts (the bug), verify.ts (what the engine accepts), diag.ts (first step is taken). Repository untouched: git status is clean.
