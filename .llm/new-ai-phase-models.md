# Agreement: a trained model for each phase

**Status: approved by the user on 2026-12-30. Now at step 1.** Only the user changes the rules below. Read this at the start of every session that works on the new AI. It carries out step 7 of `new-ai-design.md`.

## What we are building

One small neural network per phase: deployment, command, movement, shooting, charge, fight.

| | |
|---|---|
| Input | The position (the same description for every phase) and **one** possible move |
| Output | One number: how promising that move is in this position |
| Use | Code lists the legal moves, the model scores each one, the best few go to the judge, the judge picks |
| Learns from | What the AI chooses when it thinks much harder |
| Format | Its own weights file, one per phase. Each can be swapped alone |

**These do not count as a trained model:** a table of nudges, a hand-written rule, a change to the judge, or one model shared by all phases.

## Order, and where to stop

| Step | Finished when | Then |
|---|---|---|
| 1. Find the weakest phase: give one expert at a time far more options and thinking time | Every phase has a result with its 95% range | **Stop.** The user picks the first phase |
| 2. Train that phase's model | The four checks below have a result | **Stop.** Report, pass or fail |
| 3. The other phases, one at a time | The same four checks for each | Report after each. Go on only if it passed |

## Checks for each phase

1. **It is a real model:** the same move in two different positions gets different scores. An automated test checks this. A nudge table cannot pass it.
2. **It has learned:** on positions from games it never saw, it agrees with the harder thinking more often than today's expert with its nudges.
3. **It plays better:** in matches where that expert is the only difference, it beats the version players have now (rule D36 in `new-ai-build-plan.md`). That phase's nudges are off in the new version.
4. **It still plays legally:** the full test games and the web checks pass.

A phase is "done" only when all four pass. Otherwise its status is "not built" or "failed", never "part done" or "proven".

## If something does not work

- Report it as failed, with the numbers. **Do not replace it with another method**, even one that wins more games. Offer that as an option and wait.
- Fixing bugs, and changing the size, settings or amount of training of the same model, needs no approval. Anything that changes the tables above does.
- "Keep going" or "I'm away" does not lift these rules. If the next thing needs an answer, stop there and say so.

## Every report starts with this

| Agreed | Done | Different from the agreement |
|---|---|---|

The last column is never left out. If nothing differs, it says "nothing".

## Out of scope unless the user asks

Godot code, a pull request or merge, spending money, enemy replies, a new trap finder.

## Step 1: the weakest-phase test (settings fixed before the results came in, 2026-12-30)

- Both sides play the current player version. On one side, one expert only is changed; the same settings for all six:
  three times as many ideas, then the best 8 ideas (first impression within 0.15 of the best) are each played out 6 times to the
  end of the turn, half are dropped, and so on; the winner is played. For setup, "the end of the turn" is the end of the first turns
  of the battle. When moving, small questions (re-rolls, stratagems) are not looked at again.
- Pairs of games with the armies swapped, same board and dice seed. Aim: about 300 games for each phase, all boards, both sides starting.
- The phase with the largest gain in wins has the most room. Gains whose 95% ranges overlap are reported as "can't tell apart".
- What it can't show: room that only better *judging* would bring, or ideas nobody proposes. A small gain means
  "more ideas and thinking of this kind don't help here", not "this phase is perfect".
