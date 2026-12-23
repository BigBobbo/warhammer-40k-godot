# Why one round from g20 (R2 · P1 · Movement) costs ~3-4× the calc roots

These numbers are for one round from g20 compared with the two calc roots: Orks vs Custodes and Iron
Hands vs Space Wolves. They were measured on claude/w40k-sim 167d2e42b (cp13 merge plus the default
horizon). Each root ran on a single core, in process, with the AI policy, 3 options × 24 play-outs,
at the default horizon. The tool is `web/packages/whatif/scripts/root-cost.ts`, and the profiles were
taken with `--cpu-prof`. The g20 root is the e2e-midgame session at the default horizon (end of round
2, seed 4020).

## Per play-out (ms)

| root | horizon | mean | median | p90 | max | slowest 10% share | dispatched actions |
|---|---|---|---|---|---|---|---|
| g20, all options | end R2 | 691 | 780 | 1065 | 1511 | 11-12% | 128-228 |
| g20 · Let the AI play | | 943 | 919 | 1114 | 1511 | 12% | 223 |
| g20 · End movement now | | 292 | 288 | 360 | 412 | 11% | 128 |
| g20 · Push one unit 4" | | 839 | 796 | 1074 | 1171 | 11% | 228 |
| ironhands, all options | end R2 | 208 | 188 | 267 | 526 | 12-15% | 94-98 |
| orks, all options | end R1 | 173 | 166 | 203 | 490 | 10-17% | 106-107 |

A few long play-outs do not dominate: the slowest 10% take 10-17% of the time on every root. The cost
is in every play-out.

## Why g20 costs more

1. **Reserves arrival.** It takes 30.2% of g20 inclusive and 0% on both calc roots, which have no
   units in reserves.
   - At the start, P1 has 6 units in reserves. `decideReservesArrival` (ai/src/phases/reserves.ts)
     runs on every P1 movement decision while PLACE_REINFORCEMENT is listed: 16 calls per play-out,
     each covering about 2.6 units (a temporary local counter, since reverted).
   - Only 4 of those calls place a unit. The other 12 (75%) score every reserve unit, generate and
     check every candidate position, and find no legal spot.
   - Inside it: scoreReservesDeployment → evaluateAllObjectives 12.1%; computeReinforcementPositions →
     heldDupLandingObjectives 8.3%; isValidReinforcementPosition → omni-scrambler positions 3.9%;
     resolveFormationCollisions 3.9%.
   - "End movement now" skips P1's movement and with it every reserves call, which is why it costs
     292 ms against 943.
2. **More of the round is left to play.**
   - g20 starts in P1's movement, so it plays the rest of P1's turn and all of P2's turn.
   - The Iron Hands root starts in R2 · P2 · Command, which is the last player turn of round 2.
   - Orks R1 is two player turns, but small armies (6+9 units, 50 models) and no reserves.
3. **More combat.** The armies are already engaged (in_engagement flags).
   - g20 dispatches about 75 charge and fight actions per play-out; Iron Hands dispatches about 7.
   - g20 has 116 models on 28 units alive; Iron Hands has 99 models on 30 units.

## Top 10 inclusive, g20 (driver and sim loop frames above 60% left out)

| incl % | function | owner |
|---|---|---|
| 48.0 | AiDriver #noWrites (ai/src/driver/loop.ts:160) | AI4 |
| 45.4 | decide (ai/src/decide.ts:187) | AI |
| 37.6 | submit (ai/src/driver/loop.ts:237) | AI4 |
| 37.6 | decideMovement (ai/src/phases/movement.ts:105) | AI3 |
| 35.5 | engine dispatch / dispatchRun (core/pipeline.ts) | C1 |
| 30.2 | **decideReservesArrival** (ai/src/phases/reserves.ts:65) | AI (reserves) |
| 27.3 | windows handler process (engine/windows/handler.ts:81) | C1 |
| 23.3 | evaluateAllObjectives (ai/src/eval/objectives.ts:516) | AI |
| 12.1 | scoreReservesDeployment → evaluateAllObjectives | AI |
| 8.3 | computeReinforcementPositions → heldDupLandingObjectives | AI |

For comparison, Iron Hands has decideMovement at 22.1%, decideReservesArrival at 0%, LoS / targeting
(L1) at 16.9% (g20: 10.0%), and the AI movement driver's staging (L4c) at 14.5% (g20: 2.6%).

## The candidate lever, for the AI owner

The candidate is a failed-search memo for decideReservesArrival. Godot recomputes the search on every
step, so the memo must give the same answer every time:
- key it on everything the search reads (the unit positions, the reserve units, the round and the
  objectives);
- check it the self-check way: every memo hit is also recomputed and compared.

reserves.ts makes no RNG call itself. Its callees were not checked: the AI owner must confirm that a hit leaves every random stream as it was. This note does not apply the
lever; under the exactness rule, it belongs to the AI owner.
