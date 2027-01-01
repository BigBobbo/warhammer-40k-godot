# What a player thinks about in a turn of 40k

A running list of tips, phase by phase. It has two uses: a guide for players, and a list of things to check the AI against.
**It is not how the AI works.** The models learn from playing moves out; nothing here is a rule for them or part of their score.

- Rules are 11th edition, checked on 2026-12-30 against the published core rules (Wahapedia wh40k11ed); numbers in brackets are rule numbers. The tips are advice, not rules.
- ★ = raised by the user.
- **AI today** = the version people play now, read from its code: **Yes**, **Partly**, **No**, or **Built** (made, but not in the version people play).
- To add a tip: give it the next number in its phase and a line in the log at the bottom. Never renumber.

## The five questions behind almost every decision

1. What scores points this turn and next, for both of us?
2. After this move, **what can the enemy do to me once they have moved too?**
3. What is the best thing this unit can do, and where must it stand to do it?
4. Is what I gain worth more than what I'm likely to lose?
5. Which units have to act first so the others can do their job?

## Before the battle: setup

| # | Think about | AI today |
|---|---|---|
| S1 ★ | Hide units from where the enemy can be **after its first move**, not only from where it starts | **No.** It checks the view from the enemy's deployment zone only |
| S2 | You may not get the first turn: set up so that going second doesn't cost you key units | **Partly.** It prefers cover, with no separate check |
| S3 | Put your best guns where one move gives them a clear line to good targets | **Partly.** Some shooters get a place with a limited view |
| S4 | Hold your home objective with something cheap, and leave the strong units free | **Partly.** It holds it with its cheapest suitable unit first, without asking who is needed elsewhere |
| S5 | Put down the units that tell the enemy least first, the important ones last | **Yes** |
| S6 | Leave no gaps where enemy reserves can land: they need more than 8" from your units (20.04, 24.09) | **No** |
| S7 | Decide who starts in reserve. Arrivals start in round 2; whoever hasn't arrived by the end of round 3 is destroyed (20.03) | **Partly.** Deep strikers are chosen partly at random |
| S8 | Slow fighters ride in transports; characters join the unit that gains most from them | **Yes** |

## Command phase: make the plan

| # | Think about | AI today |
|---|---|---|
| C1 | Before moving anything, decide what each unit is for this turn: score, kill, block or hide | **No.** It picks the best single move, then looks again |
| C2 | Check which cards and objectives you can score this turn, and what the enemy can score next | **Yes** |
| C3 | Swap or discard a card you can't score | **Yes** |
| C4 | Units at half strength or below test for battle-shock (08.03). Shocked units control nothing, can't be given stratagems and can't start actions (01.07) | **Partly.** It weighs lost objectives, not lost stratagems or actions |
| C5 | Decide now which command points you want left for the enemy's turn | **Partly.** Each point has a price, but it doesn't save for anything in particular |
| C6 | Use once-a-game abilities in the turn when most of the army benefits | **Yes**, for the Waaagh! |

## Movement phase

**Staying alive**

| # | Think about | AI today |
|---|---|---|
| M1 ★ | Stay out of sight **after the enemy has moved**, not only at the end of your own move | **Built** (danger map, guides, model input). Today's version uses a fixed guess |
| M2 ★ | Go as far forward as you can while still just behind terrain | **Built** (guide) |
| M3 ★ | Hidden (13.09): infantry, beasts and swarms in a terrain area with light or dense features are only seen from 15", if they didn't shoot this turn or the turn before | **Partly.** Today's version forgets that shooting gives you away |
| M4 | If you can't hide from everything, hide from the enemy that hurts you most | **Built** (guide) |
| M5 | Stay out of charge range, or make the charge a long one: 2D6, and targets must be within 12" (11.02, 11.04) | **Yes** |
| M6 | At the end of your Movement phase the enemy may use Fire Overwatch: within 24", only 6s hit (15.08, 15.09) | **No.** Not considered when moving |
| M7 | Being engaged can protect you: normal shooting needs an unengaged target; only MONSTERS and VEHICLES can still be shot at, at -1 to hit (04.02, 10.06, 17.03) | **Yes.** It counts on being let go and shot anyway 4 times in 10 |

**Doing damage**

| # | Think about | AI today |
|---|---|---|
| M8 ★ | If a unit wants to shoot, end where it can **see** the target and is in range | **Yes** |
| M9 ★ | Strong shooters go where they do the **most damage to the best targets**, not just where they see something | **Partly.** The best single shot counts for every place; a guide for the most damaging place is built |
| M10 ★ | Or stay hidden this turn with a clear shot at a key target next turn | **Built** (guide) |
| M11 | Half range matters for RAPID FIRE and MELTA (24.30, 24.25). Look for an angle where the target has no cover (cover makes your BS 1 worse, 13.08) | **Partly.** Both are counted, but cover is simplified |
| M12 | HEAVY weapons get +1 to hit if no model moved more than 3" (24.16) | **No.** Not considered when moving |
| M13 | Wait hidden, close enough to charge next turn | **Built** (guide) |

**Scoring and blocking**

| # | Think about | AI today |
|---|---|---|
| M14 | Have more objective control than the enemy on the objective. Control is checked at the end of every phase and turn (14.02) | **Yes** |
| M15 | Use no more units than needed to hold it, and stand where they are shot at least | **Partly.** Guide for the safest place built |
| M16 | Screen: put a cheap unit in the way of a charge at a valuable one | **Built** (guide) |
| M17 | Block: stand where the enemy wants to walk, or where its reserves want to land | **No** |
| M18 | Spread out to cover ground, bunch up to hide. Coherency: 2" from another model, 9" from all (03.03) | **Built** (a spread-out guide) |

**Choosing the move**

| # | Think about | AI today |
|---|---|---|
| M19 | Advancing costs you the charge, actions and all guns except ASSAULT (09.06, 10.05), unless a rule says otherwise | **Yes** |
| M20 | Falling back costs you shooting, charging and actions (09.07), unless a rule says otherwise. Would staying in the fight be better? | **Partly.** It weighs the costs and the protection in M7, but not what the rest of the army could then shoot |
| M21 | Units leave a transport before it moves if they still want to move and charge; after it has moved they can't charge (18.04) | **Yes** |
| M22 | Reserves: bring them where they score or threaten at once | **Yes** |
| M23 | Move in the right order: whoever is in the way first, whoever depends on others last | **Partly.** The best-looking move goes first |
| M24 | A unit that lost models may be split up (03.03: every model within 2" of another). Bring it together again with any move, or models are removed at the end of the turn | **Yes** |

## Shooting phase

| # | Think about | AI today |
|---|---|---|
| H1 | Best target = what it's worth × the chance to destroy it or cripple it | **Yes** |
| H2 | Match the gun to the target: anti-tank into tanks, many shots into crowds | **Yes** |
| H3 | Don't waste shots on something already as good as dead: spread them | **Yes** |
| H4 | Shoot first with units that have only one good target, and keep the flexible ones for later | **Partly.** Best-looking shot first, then it looks again |
| H5 | **Is this shot worth being seen?** Shooting ends Hidden for this turn and the next (13.09) | **Built**, together with the danger map |
| H6 | Would an action score more than shooting? A unit that starts one can't shoot or charge (16.01) | **Yes** |
| H7 | Clear the screen first, so that others can shoot or charge what's behind it | **No** |
| H8 | Don't shoot away the closest models of a unit you want to charge: the charge gets longer | **No** |
| H9 | Explosives (15.05): six dice within 8", a mortal wound on each 4+ | **No.** Never used |
| H10 | A leader whose unit is dead is a unit of its own, and easy to kill: worth a few guns | **Yes**, since 2026-12-31. Before that the AI overlooked it |

## Charge phase

| # | Think about | AI today |
|---|---|---|
| R1 | How likely is the roll, and what if it fails and the unit stands in the open? | **Partly.** It counts the odds, not the cost of failing |
| R2 | Who is left after the fight, and what hits back? | **Yes** |
| R3 | Win the fight, or tie up a dangerous shooter: both are good reasons | **Partly.** Tying up isn't counted |
| R4 | Two targets at once can be better, but you must end engaged with every target and nobody else (11.04) | **Yes** |
| R5 | Where do the models end: on the objective, or in view of everything else? | **Yes**, with today's danger guess |
| R6 | Order: charge first with the unit whose result decides what the others do | **Partly** |
| R7 | The enemy may answer with Heroic Intervention from up to 12" away (15.11) | **No** |
| R8 | Is a failed roll worth a Command Re-roll (15.02)? | **Yes** |
| R11 | Declaring costs nothing: a failed roll changes nothing and after a good one you may still stay put (11.02). So declare with everyone who can, then decide | **Being built** (the trained charge model) |
| R9 | A unit that can FLY may take to the skies on a charge: 2" less, but over walls and models (21.03) | **No.** The web game does not offer it on a charge |
| R10 | Something in the way? Models can go round the corner if the roll is long enough | **In the new charge list** (today's AI knows straight lines only) |

## Fight phase

| # | Think about | AI today |
|---|---|---|
| F1 | Units that charged fight first, then players take turns (12.04). Which of your fights can't wait? | **Yes** |
| F2 | Pile in 3" so more models can strike | **Yes** |
| F3 | Share attacks between enemies when one is nearly dead | **Partly.** One main enemy; only models that can't reach it strike others |
| F4 | Consolidate onto an objective, or into the next enemy (12.08) | **Yes** |
| F5 | End out of sight of the rest of the army, or still engaged, before the enemy's turn | **Yes**, with today's danger guess |
| F6 | Counter-offensive costs 2 CP (15.12): is the unit it saves worth that? | **Yes** |

## The enemy's turn

| # | Think about | AI today |
|---|---|---|
| E1 | Keep points for Fire Overwatch, Smokescreen, Rapid Ingress and Heroic Intervention, if one of them matters | **Partly.** Weighs each when offered, doesn't plan ahead |
| E2 | Each stratagem once per phase, one stratagem per unit per phase (15.01) | **Yes** |
| E3 | Rapid Ingress (15.07): arrive at the end of the enemy's Movement phase, when it can no longer move away | **Yes** |

## Before you end your turn

| # | Think about | AI today |
|---|---|---|
| T1 | Is every objective you want really yours? | **Yes** |
| T2 | Go through the enemy's units one by one: where can each go, what can it see from there, what can it charge? | **Built** as the danger map; played out only in teaching |
| T3 | Did every unit do something useful: score, kill, block or hide? | **No** |
| T4 | Is the unit you can least afford to lose safe? | **Partly.** The judge counts expected losses, with today's guess |

## Gaps worth looking at

Found by comparing this list with the code. Nothing is decided; each needs its own go-ahead or belongs to a later phase's model.

- **H9:** Explosives is never used.
- **M6, M12, S6:** Fire Overwatch, HEAVY weapons and gaps for reserves are not considered.
- **S1:** setup looks at where the enemy starts, not where it can get to.

## How this list can be used to check the AI

For a tip that can be measured, count it over many games, for example:

| Tip | Count |
|---|---|
| M1 | Units that didn't shoot but can be shot after the enemy's move, when a safe place was in reach |
| M8, M9 | Shooters ending with no target, when one was in reach; share of the best possible damage they got |
| M14 | Objectives lost by a control difference that a unit in reach could have made up |
| H3 | Damage spent on units already destroyed |
| T3 | Units that did nothing all turn |

A low count is a hint, not a verdict: a good player breaks every one of these tips now and then. Whether the AI improved is still decided by matches.

## Log

| Date | Added |
|---|---|
| 2026-12-30 | First version. ★ tips from the user: staying hidden after the enemy's move (S1, M1, M3), just behind terrain (M2), seeing what you want to shoot (M8), best targets for strong shooters (M9), and the agreed "hidden now, clear shot next turn" (M10) |
| 2026-12-30 | Two gaps closed: the AI knows a unit in a fight is hard to shoot (M7), and light terrain counts for Hidden (M3), in the web game's own rules as well |
| 2026-12-31 | From the games between random lists: a split unit (M24), a leader left alone (H10) |
