# The shared parts of the shooting, fight and command models

Written 2027-01-01 by the study before the building. The faults it lists in the rules and the AI have been repaired since (1.249.1 and the rule repairs merged at 18:30 UTC); numbers about fights and play-outs are from before.

## The shared parts

MODEL (src/models/general-action.ts)
- Plan: plain JSON with `kind`, in the phase's own words. This is what a lesson file keeps.
- Sight { world, seat, rules }: what a plan is read against. A Look is one.
- Act { kind, unit: id|null, targets: ActTarget[], after: World, can?: {shoot, charge, act}, more?: {name: number} }. `after` is the whole expected battle right after the move (withBodies, placed, harmed, cp, vp). The cards before and after, the cost in Command Points, the points and the move of the models are all derived from world and after, so no phase writes them by hand.
- ActTarget { unit | objective | area, sent?, damage?: Damage }. None, one or several.
- ActCard { phase, kinds, more: ActNumber[] {name, group 1-5, what}, battle: boolean, actOf(sight, plan): Act }. Unknown kinds and numbers not declared in `more` throw.
- ActReader(sight, card).read(plan) gives the cards; actNumbers(card) and TARGET_NUMBERS list every number with its group; exactly(world) reads danger from the danger map, as the dealing does.
- createGeneralActionModel(weights, card, plain?) gives ActModel { name, phase, scorer(sight): (plan) => number }. Weights of another phase, or for other cards, are refused.
NETWORK: position = the movement model's own (same cards, 64 then 32). Each target goes through one small net (32 then 16) reading its unit card before, after and the difference, the enemy or friend pair card before and after, and the objective, claim and area cards, plus the target numbers. Targets are added up and the strongest kept, so order does not matter and no target is zeros. The head reads [position; acting unit before, after, difference; targets; the move's card] (64, then 2; only the first answer is used in play). Weights file: kind 'general action', phase, names, scale, actNames, actScale, targetNames, targetScale, members.
PLAY (src/acts): ACTS[phase] = { card, expert({model, keep}) }; createActModel(phase, weights); createActExpert(phase, model, keep = 3); bestActs(look, model, [{plan, option}], keep) is "the model scores all, the best few go to the judge". It strips the hand-written bonus, so the judge sees only the worlds, and where the judge sees no difference the model's order decides; six spares follow in case the rules refuse the best. choosing(baseExpert, planOf, {model, keep}) wraps today's expert; harmed(body, wounds) is hurt() with memory.
Expert.claims?(decision, world): an expert may claim a question outside its phase. Without it the routing is as before.
LESSONS: scripts/acts.ts <out> <seed> <games> --phase=shooting|fight|command --judge=.. [--share --mix=first,grid,random --dice --turns --exam --default --danger --alphabet --stop]. Hook { phase, byUnit?, consider(ask): Lesson|null }; Ask { look, seat, question, today(option), legal(option), random, due(name), mix }; Lesson { type, unit, listed, moves: [{from: first|grid|random|stay, plan, option, now}] }. Recorded per move: plan, now (today's score with nudges; -1 = not on today's list), judge (the judge alone), v (the win chance at every turn end, per throw).
DEAL: scripts/deal-acts.ts <out.bin> [--check=<weights>:<answers>] <games>. It learns from the last turn end; the one before is the second value.
TRAIN: training/movement.py recognises these files by itself; --start --hold --fold --pool --use --exam --check --out --answers --own --pick and the rest work the same. join.py and pool.py are unchanged.
MATCH: +shoot:<weights>[:<keep>] +fight:.. +command:.., with that phase's nudges off.
FARM: scripts/farm.sh <job> <minutes> acts <seed> --phase=...; trials.sh and nine.sh deal lessons whose job name starts with sh, fi or co with deal-acts.ts.

## The card of a move

Groups as in .llm/new-ai-general-inputs.md: 1 a unit, 2 its weapons, 3 a pair of units, 4 the board and the battle, 5 the move itself.

WHOLE CARDS, reused unchanged (numbers per card): unit 166 (group 1); weapon 35 (2); friend pair 32, enemy pair 49 (3); claim 20, objective 27, area 13, battle 178 (4). They are shown for the position; for the acting unit before and after the move; for each target before and after, with the pair card between the two before and after.

THE CARD OF THE MOVE (all group 5):
- act.kind.<kind>, one per kind. Shooting: shoot, action, hold, overwatch, no overwatch, end. Fight: pile in, consolidate, stand, fight next, strike, pass, use, decline, end. Command: battle-shock test, stratagem, army rule, swap a card, discard a card, use, decline, choose, end.
- act.hasUnit, act.targets (/3), act.cp (Command Points brought or spent, /3), act.vp (points at once, /5), act.mayShoot, act.mayCharge, act.mayAct.
- The movement model's own "what it opens and closes" numbers, 0 when no model moves: move.inches, across, forward; for each of sees, couldSee, seen, charge, near, engaged: Won, Lost, WonPoints, LostPoints; nearer, goalsWon, goalsLost, friendsLeft, friendsJoined.
- The phase's own numbers (ActCard.more): none yet. Each must be declared with its group.
Totals: shooting 45, fight 48, command 48.

PER TARGET (9): target.enemy, target.friend, target.gone (group 1); target.objective, target.area (4); target.sent = share of the guns or models that attack it (5); target.damage = expected wounds /10, target.share = the same as a share of its remaining wounds (at most 1.5), target.kill = chance to destroy it (3).

SWITCHED OFF: change.battle.* (178 numbers, group 4), how the move changes the battle card (Command Points, cards held). It works and is tested, but ActCard.battle is false in all three phases until the user says yes. (Answered 2027-01-01: the user allowed 27 numbers for the COMMAND model only, `battle.myCp`, `battle.myCardCount` and `secondary.<id>` for 25 cards; the agreement, addition 6. `ActCard.battle` is the list of names; shooting, fight and charge have none.)

NOT an input: today's bonus, the nudges, any judge's estimate, names, anything hidden. A test checks that other names and another order of the real mission decks leave the score unchanged to the last digit, and that no number on the card is called bonus, nudge, judge, lean or chance.

## How a phase uses them

EACH BUILDER BRANCHES FROM local/foundation AND EDITS ONLY THESE:
- Shooting: src/acts/shooting.ts, src/experts/shooting.ts, scripts/acts/shooting.ts, a new test/general-shooting.test.ts.
- Fight: src/acts/fight.ts, src/experts/fight.ts, scripts/acts/fight.ts, a new test/general-fight.test.ts.
- Command: src/acts/command.ts, src/experts/command.ts, scripts/acts/command.ts, a new test/general-command.test.ts.
The files already there are working first versions that choose from today's list. Replace their contents, keep the exported names (shootingPart, fightPart, commandPart; shootingHook, fightHook, commandHook).

STEPS
1. src/acts/<phase>.ts: settle the kinds and the plan type, and write actOf(sight, plan): pure, decided only by the sight and the plan, because play and dealing both call it. Put everything expected into `after`; use harmed() for losses. A phase number goes in `more` with its group; if it is new to the approved lists, ask the user first. Weights belong to this list: changing kinds or `more` means dealing again and training again. Lessons need no replay as long as old plans still read.
2. Make the legal list of moves (in your expert or your acts file), each an Idea {plan, option}. The option's outcomes are the expected worlds the judge will see; leave bonus out.
3. Your part's expert({model, keep}): hand the ideas to bestActs(). Steps that only move things along stay with today's expert. Use claims() for questions that come outside your phase.
4. scripts/acts/<phase>.ts: choose the decision, call ask.due(name) for the share, and give mixed() the lists `today`, `list` (the model's whole list), `random` (legal moves not on it) and `stay`. Wrap options made by hand with expected(), otherwise the judge scores an unchanged battle.
5. Try it: acts.ts, deal-acts.ts, movement.py --check, movement.py --start weights/general-judge-3.json --epochs 2 --out (scratch), deal-acts.ts --check, one match.ts game.
6. Tests: copy the style of test/general-action.test.ts; madeUpActs(seed, card, members) gives made-up weights.

DO NOT TOUCH: src/models/general-action.ts, src/acts/index.ts, src/acts/part.ts, src/cards/*, src/brain.ts, src/imagine.ts, src/same-dice.ts, src/index.ts, src/experts/types.ts, src/experts/shared.ts, src/experts/stratagems.ts, scripts/acts.ts, scripts/acts/hook.ts, scripts/acts/index.ts, scripts/deal-acts.ts, scripts/match.ts, scripts/moves.ts, scripts/farm.sh, training/*, test/general-action.test.ts, test/support/*. If one of them has to change, say so, so that it is changed once for all three. Do not commit weights.

WHAT EACH FIRST VERSION STILL LACKS
- Shooting: lessons only for a unit's own shooting, not for Fire Overwatch, and none that compare with 'end', which the expert does put on its list. The random plans follow the engine's legal targets for every model and gun. The lessons use byUnit dice, so with one throw several plans often miss together and tie.
- Fight: no random moves, so no "what's missing" check yet; PILE_IN and CONSOLIDATE lessons mix several units. Fix the melee bug in the open points first: until then a strike lesson teaches nothing.
- Command: no random moves; plans do not yet show what an army rule or a test does to units. Ask the user about the battle card's change before switching it on.

## Tests

RUN AND SEEN
- tsc -b: exit 0. eslint packages/new-ai: 0 problems. Boundary check: ok.
- Final run, 72 passed, 0 failed, 0 skipped: general-action, imagine, parts, seat, no-loop, player-version, learned-judge, referee, facts, hidden, wide-shooting.
- Earlier run, 39 passed, 0 failed, 1 skipped ("a real model" in general-charge: there are no charge weights yet): general-action, -charge, -judge, -movement, -setup, imagine, movement-model and three model-* games. After it I changed only an unused import, two new tests, a comment and the empty-array fix in cards.py.
- New test/general-action.test.ts, 12 tests: same move, other position, other score, in all three phases; the quick network against a plain re-implementation (both ways, 1, 3 and 5 nets); no, one and several targets and their order; placed models; declared groups; no names, nothing hidden; wrong weights refused; the judge sees no bonus; a turn played with a made-up model in each of the three phases; claims; the two new switches; Python and TypeScript agree (skipped where PyTorch is missing).

OLD THINGS UNCHANGED, compared with the previous commit
- One game each of charge, set-up and movement lessons: the same file, byte for byte apart from the commit name.
- deal-moves.ts on that charge game: the same bytes.
- Training on charge lessons and on movement lessons: the same weights; for movement the same exam and --check output too.

END TO END with real play-outs
- Shooting: 4 games, 37 decisions, 217 moves, dealt, 2 rounds of training, two nets joined, --use, --hold, --pool and --check run, TypeScript and Python at most 0.0006 apart. Then one pair of match games with +shoot: and one pair with all three phases at once: all played to the end.
- Fight: 1 game, 14 decisions, at most 0.0002 apart. Command: 1 game, 9 decisions, at most 0.0003 apart.
- These weights learned from a handful of moves and say nothing about strength. They are only in /tmp/claude-0/s/470026211756/scratchpad/foundation.

NOT CHECKED: farm.sh itself (only its packing, by hand); trials.sh and nine.sh (syntax and the dealing line only); the browser; the remaining whole-game tests in the folder. I did not look up any rule on Wahapedia: rule numbers in my comments are copied from existing comments in the repo.

## Timing

Measured on a machine about four times overloaded by others (load 16 to 19), so processor time is the better guide.
- Scoring, 8 against 9 units, 3 targets a move: 1.1 to 2.2 ms of processor time per move, about the same with 1 or 5 nets (3 to 5 ms on the clock); about half of it is making the cards. Reading the position: about 10 to 40 ms, once (about 290 ms the first time).
- So 320 moves, every unit with 40 plans, take roughly 0.4 to 0.7 s of processor time. A shooting expert that scores all units again before every step should keep its lists short or keep scores.
- Lessons: about 1 to 2 s for each move and throw (two turns). One game gave 27 decisions and 159 moves in 321 s (every unit asked, one throw, hand judge), another 6 decisions in 48 s. With --judge=mix:0.5 the game between the lessons also takes time: 63 s in one game, about 220 s in another under load.
- Dealing: 217 moves in 16 s. Training: 2 rounds on 37 decisions in 3 s.

## Open points

- ASK THE USER: may the command model be shown how a move changes the battle card (Command Points, mission cards held)? It is built and switched off. Without it, which card is thrown away is not shown at all: two discards get the same score. (Answered 2027-01-01: the user allowed 27 numbers for the COMMAND model only, `battle.myCp`, `battle.myCardCount` and `secondary.<id>` for 25 cards; the agreement, addition 6. `ActCard.battle` is the list of names; shooting, fight and charge have none.)
- ASK THE USER, or list under "Different": the four numbers about what the attacks do to a target (share of guns sent, expected wounds, share of its wounds, chance to destroy). They are facts from the damage tables that the pair cards already use, but here for the exact attacks of this move.
- DIFFERENT: these lessons draw both players' mission cards by chance (the same for every move compared). The movement and charge lessons draw them in the order of the alphabet, because that is how the decks are kept secret. --alphabet gives the old way. I left the old lessons alone because charge lessons are being played right now.
- DIFFERENT: when the question comes in the enemy's turn, a play-out lasts three turns (the rest of this one, ours, the enemy's next). I read "the end of the enemy's next turn" that way; --turns changes it.
- DIFFERENT: shooting and fight lessons give a unit the same dice whomever it attacks (byUnit). Otherwise two plans that differ by one gun would roll differently for all guns.
- The judge now picks without the hand-written bonus. Where the worlds look the same to it (battle-shock test, an action scored later) the model's order decides. What an action pays later is therefore not seen by the judge, unless the phase puts it into the option's world.
- EXISTING BUG, also seen here: today's AI achieves nothing when it strikes in melee. In all four strike decisions of my fight game, striking gave exactly the same result as not striking. The cause reported in the fight study is that src/experts/fight.ts sends model names where the engine wants numbers. Fix this before fight lessons are played; it also changes the play-outs of every other kind of lesson.
- Also seen in a play-out: a Hammerfall Bunker, a building, declares a charge. I did not look up the rule or the cause.
- From the earlier studies, not checked or fixed by me: extra-attack weapons are counted twice; spent one-shot weapons are still offered; the command expert may throw away cards about to score.
- MERGING: the other builder's uncommitted work on speed (local/speed) changes src/cards/build.ts, net.ts and lanes.ts. A trial merge with its files as they were about 17:45 gave no conflicts. It also adds a shared layout function in lanes.ts; afterwards src/cards/act-lanes.ts could use that and become shorter. The tests have to be run on the merged code.
- scripts/acts.ts repeats about 30 lines of scripts/moves.ts (today's score, play-outs), because moves.ts starts playing as soon as it is loaded and had to stay as it is.
