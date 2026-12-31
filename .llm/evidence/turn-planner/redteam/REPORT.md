# Red-team review of the "replace the AI" idea (before the planner contests)

Report of an independent review agent, unedited apart from folder paths. Its numbers are its own.

**Verdict:** forking and cost are feasible. A big-bang rewrite is not justified by the evidence. Build turn-level search on top of the current AI first, and replace parts only where they are shown to block gains.

I ran one short process. Probe numbers come from the sibling session's live files in `scratchpad/probe/s1-4.jsonl`.

## Potentially fatal

**1. The "+13 VP" estimate is mostly selection noise.**
- The probe picks the best of 15 alternatives, confirms with only 8 seeds, and books the gain only when it is positive (`probe2.ts`).
- With zero real effect, the measured noise alone would claim about **+7.5 VP/game** (0.4·sd/√8, summed over turns).
- Without the positive-only rule, the fresh-seed gain is +1.5 ± 0.7 per turn, so at most ~7 VP/game, and only inside the simulator.
- Real result, now 12 pairs: **+4.5 ± 6.2 (standard error)**. At 10 pairs it was −0.5. This neither confirms nor kills the idea.
- Pair sd is ~21, so detecting +5 VP needs ~145 pairs.

**2. Better objective orders may be worth little.**
- `40k/tests/bench_baselines/2026-08-27_next_steps.md`: an LLM commander whose orders were obeyed ~95% of the time gained **+0.3 VP/game**.
- About half those games were identical to baseline.
- Caveat: one Custodes mirror, 6 seeds, round-level orders. The user's Orks vs Custodes lists may behave differently.
- In `tools/ai_lab/results/2026-10-31/STATUS.md`, single better decisions re-checked at +4 to +8 VP, but bundled into rules they gave only +0.8 [−1.0, 2.6]. This favours searching each position over hand-written rules. It does not favour a rewrite.

**3. The current AI cannot carry out "whole-army plans".** The overrides cover only:
- **Move:** one objective id plus a mode (`movement.ts:398-414`). There is no free position, firing lane, screen point or move order. Reserves, disembarks, proactive stratagems and engaged units are decided earlier (`:123-128`, and in `selectMovementAction`), so the move override never reaches fall-backs.
- **Shoot:** one target per unit (`shooting.ts:209-227`).
- **Charge:** a target list or a skip (`charge.ts:1000`).
- **No rollout override** for stratagems, fight order, secondaries, attachments or deployment. Static plans cover some setup.

The "small move maker" is therefore the bulk of the rewrite. `assignment.ts`, `compute.ts` and `collision.ts` alone are 4,400 lines. The engine lists action types per unit, not model destinations.

## Serious

**4. Play-out policy and opponent bias.** Both seats play the old AI after the plan, so search learns to exploit that AI. A scorer trained on its games inherits the same blind spots. Beating the old AI is not evidence of beating a human.

**5. The simulator can see hidden cards.** The shuffled secondary deck is in the state for both players, and draws take from its front (`engine/src/missions/secondary/deck.ts:82,226`). `runPlayoutState` clones the state as is. Every play-out therefore knows future draws, and so did the probe. Reshuffle unseen cards per play-out.

**6. Reactive decisions cannot use the search as designed.** Stratagem windows are answered synchronously inside dispatch, and must match on the room and the AI replica (`web/apps/game/src/ui/ai-seat.ts:76-82`). A time-budgeted parallel search would desync them. Either keep a fast deterministic rule there, or turn windows into explicit asynchronous actions.

**7. Compute has no slack.**
- The crude probe used 68 play-outs, ~48 core-seconds per turn. That is **~12 s on 4 cores**, the entire budget, to test 15 options poorly.
- Mid-game cost to the end of one round averages 0.69 s (0.94 s for the plain AI option), dominated by reserves (`sim/perf/g20-cost.md`).
- The browser runs at Node speed (`.llm/perf/z5-runner`), but the pool uses cores minus 1 (`browser.ts:29`).
- I found no phone timing, so phone speed is unverified. Probe processes used 0.6-1.1 GB each in Node; check phone memory.

**8. Coverage.** Codex AI exists only for Orks, Custodes, Space Marines and Space Wolves. A learned scorer needs held-out armies, missions and layouts.

**9. Two AIs.** The TypeScript AI is validated bit-for-bit against Godot. A web-only AI ends that parity. Decide first whether Godot is frozen.

## Not blockers

- **Forking works.** Cloning takes 3.9 ms for ~140 KB of state. All 44 forks (28 at phase entry, 16 mid-phase) played to the end of the round without errors.
- **But a mid-phase fork is not faithful.** Each play-out gets fresh AI memory (`ai-game-core.ts`) and restarted dice counters (`run.ts`). Fork at turn or phase starts, or carry the AI memory.
- **Online is unaffected.** Online games have no AI seat (`core/seats.ts:11-15`); the AI runs on the player's device.

## What must be true

- Search shows a real paired gain with hidden cards reshuffled.
- Gains survive a different opponent policy.
- Short horizon plus scorer ranks plans like full play-outs do. The lab found end-of-next-round scoring has 4-6x less noise per seed (one matchup set).
- Richer plans beat objective orders.

## Best alternative: replace gradually

1. Keep the driver, legality, movement geometry and reactive rules.
2. Add a turn planner above them: sensible candidates, a short horizon, successive halving, and the old AI's turn as the default unless an option is clearly better.
3. Extend the overrides: positions, staging, reserves timing, multi-unit focus and charge.
4. Search pre-battle choices early. They get minutes rather than seconds, and the same reports found deployment and reserves changed games most.
5. Fit a small scorer. Test destroyed and exposed points as inputs, still predicting final VP margin.
6. Retire old modules one at a time, each behind a paired test.

## Experiment to demand first

A pre-registered "is there headroom?" test on the user's two lists:
- Both seats, ≥150 paired games, decks reshuffled, ~10x the planned compute.
- Arms: (a) current overrides; (b) a prototype with positional and multi-unit plans.
- Play against the old AI **and** a deliberately altered opponent (aggressive or defensive profile).
- At today's budget, one arm costs ~10 core-hours; at 10x, ~100.
- **Go** if the lower 95% bound is above +3 VP against both opponents. If (a) fails and (b) passes, the move maker is the bottleneck, so rewrite that. If both fail, more compute or a learned scorer will not rescue the design.
