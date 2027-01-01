# Building the shooting, fight and command models: one session a phase

Read first, in this order: `.llm/new-ai-phase-models.md` (the agreement; its rules bind you, nobody but the user changes them), `foundation.md` here (the shared parts and which files are yours),
your phase's plan here, and in `.llm/new-ai-general-inputs.md` the sections "Command, shooting and fight models" and "The melee fault".

**What you deliver:** the code of your phase's part, its teacher hook and its tests, pushed to your own branch. No lessons, no weights, no exam games: those come afterwards on all helpers.

**Fixed rules**
- One small net: position + **one** possible move in, one score out; code lists the legal moves; the model's best few go to the judge. No hand-written bonus, nudge, price or judge's estimate as an input. No name of a unit, weapon or stratagem as an input.
- **No new number about the position.** The move's card holds only the approved kinds: cards of the acting unit and its targets before and after (as expected), the pair card, the kind of action, what it costs or pays (Command Points, points), and the
  facts from the damage tables that `general-action.ts` already has for a target. `ActCard.battle` is the list of battle-card numbers a phase may see: the 27 the user allowed (2027-01-01, addition 6 of the agreement) for command, none for the others. Anything else you find you need: leave it out, and tell the coordinating session.
- The list of moves matters most: a fair grid plus random legal moves, so that the model does not depend on somebody's ideas. `from: 'random'` moves must be drawn from everything the published rules allow (within reason), because the
  "what's missing" check compares them with the listed ones.
- 11th edition rules only, checked against the published text. If the engine breaks a rule, report it (rule, file, line, seed); do not work around it, do not weaken a test.
- The AI must never see hidden information (`redact`). With no weights given, play must stay exactly as it is today.
- Edit only the files `foundation.md` names as yours. If a shared file has to change, say exactly what and why, so that it is changed once for all three.
- Web code only. Nothing under `40k/`. Keep debug logs.

**Before you say it is done**
1. `npx tsc -b`, `npx eslint packages/new-ai` clean; the whole new-AI suite passes.
2. Your own tests: what is on the list for made-up positions; every listed and every random move passes the engine's own check (count refusals over several whole games with random lists, report them); the card of a move tells two different
   moves apart; the same move in two positions gives two scores (made-up weights); a whole game with a made-up model under the referee (`test/support/referee.ts`) without a remark.
3. End to end, small: lessons (`scripts/acts.ts`, scratch seeds from 17,046,000 for shooting, 17,047,000 for the fight, 17,048,000 for command), deal, train 2 rounds, `--check` between Python and TypeScript, one pair of match games. Throw the weights away.
4. Measure and report: decisions a game with at least two different moves, moves a decision, share of ties, seconds a decision for the lessons with the settings you propose, and how much of the difference between two moves is luck with 2, 4 and 8 throws. Propose `--share`, `--mix`, `--dice`.
5. Commit and push to your own branch, merge `claude/magical-euler-r2aat9` into it first. Then send the coordinating session: what is covered, what is not, the numbers of step 4, anything that differs from the plan or the agreement.

An independent reviewer will then try to break it.
