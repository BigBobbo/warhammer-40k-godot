# AI Improvement Log

## Session: 2026-12-28 — Ork fighting loop: deployment fixed, five candidates, none accepted (Node runner)

Protocol: `.llm/ork-fight-loop.md`. Tool: `web/tools/ai-lab/fight-diag.ts` (points lost by phase, dealer and victim; what each
charge dealt and cost).

### AI5-DEPLOY-FIT is now on for new games
A big base that could not be placed went to reserves, could not be placed there either, and was destroyed at the end of round 3.
That happened to the 600-point Stompa in 3 of 30 games against Custodes, and in 0 of 30 with the fix.
It is a bug fix, not a strength gain (100 seeds, both seats, against the 2026-12-27 baseline; the update of `main` in between
did not change the 6 games replayed to check):

| Orks vs | VP margin | Change | Ork secondary |
|---|---|---|---|
| Custodes | -20.2 -> -23.4 | -3.3 +/- 1.8 | -2.7 +/- 0.7 |
| Marines | -1.1 -> -4.7 | -3.7 +/- 2.1 | -2.9 +/- 0.7 |
| Wolves | 2.2 -> 5.0 | +2.8 +/- 2.2 | -0.7 +/- 0.6 |

Likely reason for the secondaries (not proven): units arriving from reserve were well placed to score them.

Known limit, seen in the web game (`recon_stomps`, seed 2): the search tries only rotation 0, so in a crowded zone the Stompa
still went to reserves. Next step: try other facings, and place the biggest bases first.

### Where the points go (Orks vs Custodes, 30 games, deployment fixed)
- Custodian Guard kill about 660 points of Orks a game in melee; Custodes charge 8.8 times a game (75 points dealt, 9 lost each),
  Orks 3.4 times (29 dealt, 37 lost each).
- The Stompa deals about 230 points and loses about 75 of its 600: it ends up behind walls and charges 0.2 times a game.

### Candidates (seeds 31001-31100, both seats, 200 games per arm; +/- standard error)

| | Candidate | Compared with | VP margin |
|---|---|---|---|
| 1 | R13-GROUND: open ground and light terrain cost vehicles and bikes nothing (a rules fix) | control | **+4.9 +/- 1.3** |
| 2 | 1 + AI5-ROUTE: walk round walls | 1 | +1.1 +/- 1.1 |
| 3 | 1 + stand off (`THREAT_CHARGE_PENALTY`, `THREAT_CLOSE_MELEE_PENALTY` 2 -> 6) | 1 | -1.5 +/- 1.1 |
| 4 | 1 + AI5-CHARGE-TRADE: no losing charges off an objective | 1 | -1.2 +/- 0.8 |
| 5 | 1 + bolder (the same two parameters 2 -> 0.5) | 1 | -1.2 +/- 1.2 |

**Held-out (seeds 50001-50100, candidate 1, played once): rejected.** Margin -20.9 -> -20.0, +0.9 +/- 1.5; Ork wins 45 -> 31 of 200.
Marines and Wolves were not played.

### R13-GROUND is still a rules question
11e 13.06 has no cost for crossing ground-level terrain areas or light terrain, and 11.04 makes a charge move like any other.
The engine charges vehicles, monsters and bikes +2" per piece (and the piece's height for stopping on it), and 12" or more on a
charge. It stays opt-in until the user decides, because it changes the game for human players too.

### Lessons
- 100 seeds are not enough either: the same change read +4.9 and +0.9. Effects under about 5 VP need several hundred seeds.
- The caution parameters are near a flat optimum: both directions lost a little.

## Session: 2026-12-27 — Ork primary scoring: five candidates, none accepted (Node runner)

Protocol: `.llm/ork-primary-loop.md`. Baseline: `40k/tests/bench_baselines/2026-12-27_two_sided_w13.md`. New games are unchanged:
everything below is opt-in (`OPT_IN_DEFECT_IDS`).

### What the records showed (Orks vs Custodes, tuning seeds 30001-30030)
- **Big bases get stuck behind ruins.** On turns with an objective move the Stompa covered about 3.6" of 10", Warbikers 4.8" of 12".
- **4.5 of 17 Ork units start in reserves by accident.** The deployment retries space oval bases as round ones, every formation is
  refused, and the unit falls back to Strategic Reserves (in the fixtures that start at deployment).
- **Spare units trickle to the enemy home objective** (about 21 OC on it), because a capped OC need calls the centre "taken".
- Orks hold the centre in about 40% of games in round 2 and under 10% by round 5; they have lost about 12 of 17 units by then.

### Tuning results against the control (paired, 30 seeds, both seats, 60 games; +/- standard error)

| | Candidate | VP margin | Ork primary |
|---|---|---|---|
| 1 | AI5-ROUTE (rigid): walk round terrain by route length | +1.1 +/- 2.8 | +2.7 +/- 1.6 |
| 2 | AI5-DEPLOY-FIT: set up oval bases by their real shape (15 seeds only) | -5.3 +/- 5.1 | -1.2 +/- 2.2 |
| 3 | 1 + AI5-MASS (no cap mid-board, no trickle to the enemy home) | +1.4 +/- 2.5 | +2.6 +/- 1.4 |
| | 1 + 2 + 3 | +2.1 +/- 3.6 | +2.1 +/- 2.1 |
| 4 | AI5-ROUTE with a spot per model (the version kept) | +0.2 +/- 2.5 | +2.2 +/- 1.6 |
| | 4 + 2 + 3 | +2.0 +/- 3.6 | +3.0 +/- 2.2 |
| 5 | 4 + 2 + 3 + AI5-ORK-AGGRESSION | **+5.8 +/- 4.0** | +4.1 +/- 2.1 |

### Held-out seeds 40001-40100 (candidate 5, 200 games per arm, played once): rejected

| | Control | Candidate 5 | Change |
|---|---|---|---|
| VP margin (Ork - Custodes) | -22.9 | -21.7 | **+1.1 +/- 2.0** |
| Ork primary | 27.3 | 28.5 | +1.2 +/- 0.8 |
| Ork secondary | 23.0 | 21.8 | -1.2 +/- 0.7 |
| Ork wins | 33 | 23 | -10 |
| Points lost, Orks / Custodes | 1194 / 792 | 1224 / 798 | |

A game also takes about 70% longer to play (14.6 s against 8.6 s, both arms run together on a full machine).
Marines and Wolves were not played: the candidate had already failed.

### Lessons
- 60 tuning games are too few: the standard error is 2.5-4 VP. 100 seeds in both seats give about 2, so look for effects of 5 VP or more.
- Getting more Orks onto the table and to the middle does not help while they lose the fight there (1,194 points lost for 792).
  The next loop should start from the trade, not from movement.
- AI5-DEPLOY-FIT mends a real fault; whether to play it for its own sake is a product decision, not a strength gain.
- `web/tools/ai-lab/ork-diag.ts` prints, turn by turn, where each unit is and the OC on every objective.

## Session: 2026-12-24 — Orks arrive from reserve, price charges properly, and charge more (Node runner)

### Starting point
"Neither army ever kills a unit" is no longer true: baseline games have 10-20 units destroyed. The remaining
problem was one-sided. Over 20 Search and Destroy games the Orks won 0, killed 2.6 units a game and lost 12.5.

### How it was measured
- Two Search and Destroy starts: `bundle:cf_g08_...` (Orks P1) and `asym_2000_predeploy` with the 11e layout
  `take_and_hold_vs_purge_the_foe_2` (Orks P2, the AI deploys). Same seeds in every arm, so differences are paired.
- Tuned on seeds 1-10, then checked on seeds 11-20, which were not looked at before (20 games per arm).
- New bench flag `--bench-rules-profile=fixed[,-ID]`: plays what a new game in the app plays. Without it the runner is
  Godot-faithful and fixes behind the defect switch do nothing.
- Points destroyed is a better signal than units destroyed: a 45-point unit and a 600-point Stompa both count as 1 kill.

### What was wrong, and the fixes (all behind the defect switch, in `FIXED_DEFECT_IDS`)

1. **AI5-RESERVE-PLACE: a fifth of the Ork army never arrived.** 66 Ork units in 20 games (3.3 of 17 per game) were
   destroyed in reserve at the end of round 3. The AI planned set-ups the Movement phase refuses: it ignored walls, tested
   model centres instead of whole bases against the 6" edge band, and only knew one formation, which 75 mm bikes do not fit.
   It now tries several formations at each ranked spot and uses the first one the phase's own validation accepts
   (`web/packages/ai/src/move/arrival-placement.ts`; normal arrivals and Rapid Ingress). Lost in reserve: 66 -> 0.
2. **AI5-CHARGE-REACH: reachable charges were skipped.** Terrain was priced along one line to the target model's centre, so
   a target round a corner looked like a 20-35" climb. The AI now uses the cheapest legal end position round the target
   (`chargeReachNeed` in `move/charge-move.ts`). Completed Ork charges +38% on seeds 1-10.
3. **AI5-ORK-AGGRESSION: Orks take more risks.** Faction aggression 1.2 -> 2.2 (a profile value still wins). +30% charges.

### Results on the held-out seeds (paired, mean +/- standard error, 20 games)

| | Ork kills / game | Custodes points destroyed | Ork points lost | VP margin (Ork - Custodes) |
|---|---|---|---|---|
| Before | 3.10 | 837 | 1263 | -36.1 |
| Fixes 1 + 2 | 4.20 | 1101 | 1085 | -23.0 |
| Change | **+1.10 +/- 0.45** | **+264 +/- 91** | -178 | **+13.1 +/- 5.8** |

Fix 3 on top, over 40 games: more charges, but kills (+0.05 +/- 0.3) and VP unchanged within noise. It is there because
risk-taking Orks were asked for, not because it wins more. The Orks now trade about evenly in points but still lose most
games on VP (1 win in 20).

### Tried and not kept
- `CHARGE_RETALIATION_WEIGHT` 0.5 -> 0.1 (ignore the fight back): kills went down (4.1 -> 3.5, 20 games, so only a hint). Reckless charges into
  Custodes feed them units.
- `FIX_ADV_ENGINE_PREDICATES`, and stronger enemy-seek / firing-position weights: no measurable effect.
- `FIX_CHARGE_REROLL_ODDS` cannot be tested on Node: `unit_has_detachment_charge_reroll` is not ported and the game errors.

### Next ideas
- **Stompa charges (needs a rules decision).** The engine prices the same ground very differently: a Normal move pays about
  4" of climb where a charge pays about 28" (`chargeTerrainPenalty`: legacy height x 2 for every overlapping piece). The
  600-point Stompa (12 expected melee damage a fight) declared 8 charges in 20 games because of it.
- Most Ork damage is the Stompa's and the Deffkoptas' shooting; Stormboyz do about 1 wound per charge into Custodes. Use small
  squads for objectives and the big hitters for kills.
- Primary VP is now the main gap (held-out seeds: Orks 23 primary + 27 secondary, Custodes 41 + 33).

## Session: 2026-02-25 — First Kills Achieved in AI vs AI

### Problem
In AI vs AI matches, neither army was killing any opposing units. After 4+ rounds of play, zero casualties occurred on either side.

### Root Cause Analysis (3 critical bugs found)

#### Bug 1: Shooting failed due to missing Line-of-Sight validation
**File:** `AIDecisionMaker.gd` — `_build_focus_fire_plan()`

The focus fire plan built a damage matrix that checked weapon range but NOT Line of Sight (LoS). The plan would assign weapons to targets behind terrain, and when the SHOOT action was submitted, `RulesEngine.validate_shoot()` rejected it with "No valid targets in range and LoS". The AI then fell back to SKIP_UNIT, meaning the shooting unit did nothing.

**Fix:** Added `_can_shooter_see_target()` helper that calls `RulesEngine._check_target_visibility()` to verify both range AND LoS. Integrated this into:
1. The damage matrix computation (zero damage for unseen targets)
2. The per-unit assignment filtering (drop assignments where LoS is blocked)

#### Bug 2: Charge move models not making base-to-base contact
**File:** `AIDecisionMaker.gd` — `_compute_charge_move()`

The charge move computation had two issues:
1. A 2px safety gap (`+ 2.0`) when computing base contact distance, which placed models just outside the 0.25" (10px) tolerance that `ChargePhase._validate_b2b_contact()` uses
2. The `_adjust_charge_position()` function pushed models AWAY from non-target enemies, inadvertently moving them far from charge targets

**Fix:**
- Changed base contact distance to `my_base_radius + target_base_radius + 1.0` (1px only)
- Added a post-adjustment enforcement that forces base-to-base contact regardless of non-target enemy avoidance, matching the ChargePhase's 10px (0.25") tolerance

#### Bug 3: Multi-model charge overlaps
**File:** `AIDecisionMaker.gd` — `_compute_charge_move()`

When a multi-model unit (e.g., Witchseekers with 3 models) charged, all models were directed toward the same point, causing self-overlap validation failures.

**Fix:** Added angular offset for subsequent models — each model after the first is rotated 60 degrees around the target to spread them into a fan formation, preventing overlap.

### Aggression Improvements

#### Ork Faction Aggression Increased
- `FACTION_AGGRESSION_ORKS`: 1.8 → 2.2 (makes Orks significantly more willing to charge and advance)
- `STRATEGY_EARLY_CHARGE`: 0.6 → 0.4 (much lower charge threshold in rounds 1-2)
- `MELEE_AGGRESSION_ENEMY_SEEK_BONUS`: 8.0 → 12.0 (melee units prioritize closing distance)
- `MELEE_AGGRESSION_CHARGE_RANGE_BONUS`: 12.0 → 16.0 (bigger bonus for reaching charge range)
- `MELEE_AGGRESSION_ADVANCE_THRESHOLD_INCHES`: 18.0 → 30.0 (advance toward enemies from farther away)
- `MELEE_AGGRESSION_MIN_MOVE_RATIO`: 0.5 → 0.7 (always move at least 70% of movement toward enemy)
- `THREAT_MELEE_UNIT_IGNORE`: 0.15 → 0.05 (melee units barely penalized for being near threats)

### Results

**Before changes:** 0 kills across 4+ rounds, all shooting failed, all charges failed
**After changes:**
- Shooting successfully landing hits and dealing damage (Caladius Grav-tank dealing 4+ wounds per shooting phase)
- Blade Champion successfully charged Warboss (97% probability, 4" distance)
- **Warboss DESTROYED** in melee: 5 attacks, 4 hits, 4 wounds, 1 Devastating Wounds, 1 casualty
- Warboss went from 6 wounds → 2 (shooting damage) → 0 (melee kill)

### Files Modified
- `40k/scripts/AIDecisionMaker.gd` — LoS checking, charge positioning, aggression constants
