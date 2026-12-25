# Fight parity audit (session Y6, 2026-12-22)

Engine `web/packages/engine/src/phases/fight` + `src/attack/melee.ts` against Godot
`40k/phases/FightPhase.gd` + `40k/autoloads/RulesEngine.gd` (melee) and the Orks / Custodes
codex fight rules (`40k/scripts/codex/orks/*`, `40k/scripts/codex/custodes/*`).

Columns:
- **Engine**: ported? (file).
- **Tests**: the engine test that proves it, against Godot (a Godot test port, a Godot golden, or
  the recorded-game replay oracle).
- **UI (Z2)**: Z2's board / ui-kit on `claude/w40k-z2-ork-stratagems` `a4412c8b`. "list" means the
  board offers the engine's `availableActions` row and has no dedicated handling.
- **AI**: `web/packages/ai/src` (AI2 owns fight AI).

**Godot run (2026-12-23, Godot 4.4.1 headless in the container).** Every Godot test the ports
come from was run in Godot itself, so the ported asserts are Godot's real behaviour, not
assumptions:

| Godot test | Godot result | Engine port |
|---|---|---|
| `test_fight_cancel_selection_11e.gd` | 27/0 | `fight-cancel-selection` |
| `test_staged_fight_phase_flow.gd` | 20/3 (the 3 are the interactive-saves path, matching `ci/direct_known_failures.txt`) | `fight-staged-flow` (both paths) |
| `test_melee_defender_allocation_11e.gd` | 9/0 | `fight-staged-flow` (E-1) |
| `test_ork_codex_fight.gd` | 201/0 | `ork-fight-godot-ports` + earlier ports |
| `test_custodes_codex_fight.gd` | 155/0 | `custodes-fight-godot-ports` + ai `custodes-fight-ai-godot-port` |

- **G-FIGHT** (new): `40k/tools/parity/export_fight_goldens.gd` → `test/fixtures/godot-fight-goldens.json.gz`
  (exported from the clean commit 2c422e20) → `test/fight-godot-goldens.test.ts`.
  - Godot's real FightPhase is entered through PhaseManager on the Orks / Custodes saves.
  - Each case plays every action to the end of the phase. A digest (models, flags, CP, window + offers,
    members, dice, RNG counter) is compared after each action.
  - 11 cases:
    - TOO ARROGANT TO DIE, ORKS IS NEVER BEATEN (Fight On Death end to end)
    - INFESTED WAR ZONE, FLYIN' HEADBUTT, VICTORY BEFORE DEATH, SUPERHUMAN FOCUS
    - SWEEPING ADVANCE and ACROBATIC ESCAPE, each used and declined
    - E-1

- **G-FIGHT-ORKS** (new): `40k/tools/parity/export_fight_orks_goldens.gd` → `test/fight-orks-godot-goldens.test.ts`
  (golden exported from the clean commit 2de1eb07). 63 cases through Godot's live FightPhase, all exact:
  - the 9 Orks fight stratagems + BREAKIN' HEADS (battle-shock in the fight phase), used / refused-without-choice / declined / not offered;
  - windowed abilities (Rokkit Charge, Warpath, Kunnin' Infiltrator, Aerial Manoover, Burna / Boom Bomb), passive and defensive abilities, One Last Kill;
  - detachment rules (Get Stuck In, Displays of Savagery, Mob-handed Brutality, Da Hunt is On, Try Dat Button!, 'Ard as Nails, Visions of Violence);
  - Waaagh! at 11e (riled-up 5+ invuln), enhancements (Ferocious Show-off, Brutal But Kunnin', Proper Killy, Throat-slittas, Warphead, Headwoppa's);
  - Epic Challenge, Counter-Offensive, Deadly Demise of Ork units.
  - Not in the Fight phase (file:line in the report): Krump and Run (MovementPhase.gd:5159-5186), the 10e Throat Slittas
    (ShootingPhase.gd:587-590), MOB MENTALITY / IMPENDING KRUNCH / Krushin' Impetus (other phases' windows), Drive-by Krumpin' (10e).
- **G-FIGHT-CUS** (new): `40k/tools/parity/export_fight_custodes_goldens.gd` → `test/fight-custodes-godot-goldens.test.ts`
  (golden exported from the clean commit 0fb7eaad). 83 cases, all exact: the 11 Custodes fight stratagems, VIGIL UNENDING /
  IN AURAMITE CLAD / SUPERHUMAN FOCUS / GILDED CHAMPION in the fight phase, every Ka'tah stance + Master of Ka'tahs + favoured
  stances, detachment rules, datasheet abilities, enhancements (incl. Unstoppable Destroyer, Superior Creation at the Fight
  exit), Counter-Offensive, Epic Challenge, exit expiry.
- Engine fixes these two oracles found: **E-4** (7b66cacb) the kill scan (Deadly Demise, kill credits, secondary reports)
  after USE / DECLINE_WINDOW_STRATAGEM, as FightPhase.execute_action does (FightPhase.gd:377-381); **E-5** (Z1 9323921be,
  cherry-picked as c2675106) Ork enhancement attack bonuses were never applied (OrkAbilities11e.gd:821-822). Godot gap
  copied: **Y6-8** VIGIL UNENDING / IN AURAMITE CLAD outlive the attack in the fight phase (Z4).

Evidence that covers many rows at once:
- **R-CF**: `replay-fight-segments.test.ts`: the 4 codex-free games, all 40 FIGHT segments exact
  to the exit (chained from CHARGE, extended hash).
- **R-CX** (new): `replay-fight-codex-segments.test.ts`: the 14 Orks / Custodes codex games,
  all 140 FIGHT segments exact to the exit.
  - The recordings contain the army rules (Waaagh!, Ka'tah), Fights First, Counter-Offensive and
    Epic Challenge.
  - They contain no detachment fight stratagem, no Fight On Death and no Sweeping Advance (a text
    scan of the bundles finds none), so R-CX is no evidence for those.
- **S-Y6**: Y6's scenario migration (`scenarios-engine-y6.test.ts`, 267/271 Godot windowed
  scenarios at their Godot outcome).
- **G-STRAT**: Z1 / Z4's stratagem goldens (`ork-stratagem-goldens`, `custodes-stratagem-goldens`,
  `custodes-family-goldens`).
  - They call Godot's codex code directly on sampled replay states: eligibility, validate, apply,
    hooks, AI kind and score.
  - No live FightPhase.

## 1. Fight steps and actions

| Godot action | Engine | Tests | UI (Z2) | AI |
|---|---|---|---|---|
| PILE_IN / END_PILE_IN (12.02 global step) | flow.ts | gut-ports `test_global_pile_in_11e`, `iss066`; R-CF; R-CX | flows / interact / dialogs | fight.ts, move/pile-in.ts |
| SELECT_FIGHTER (12.04 sequencer, Fights First) | flow.ts + rules/fight-sequencer.ts | gut-ports `no_dupe_ff`; **new** `fight-cancel-selection`; R-CF; R-CX | list + interact (targets from the result) | fight.ts, driver |
| CANCEL_FIGHTER_SELECTION | flow.ts | **new** `fight-cancel-selection.test.ts` (port of `test_fight_cancel_selection_11e.gd`, 2 tests) | prompt.ts | n/a (Godot AI never cancels) |
| SELECT_MELEE_WEAPON | flow.ts | S-Y6 `fight_one_weapon_per_model_11e` (pass) | n/a: Godot's UI never sends it either (`FightController._on_select_melee_weapon_pressed` has no caller); weapons are picked in ASSIGN_ATTACKS | n/a (Godot AI assigns directly) |
| ASSIGN_ATTACKS / CONFIRM_AND_RESOLVE_ATTACKS | flow.ts | R-CF; R-CX; gut-ports | interact / dialogs / forms | fight.ts, fight-auto-assign |
| ROLL_DICE (auto / interactive / staged) | flow.ts, staged.ts | R-CF; R-CX; gut-ports `enemy_swing_staged`; **new** `fight-staged-flow` | flows | fight.ts |
| CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES | staged.ts | **new** `fight-staged-flow` (port of `test_staged_fight_phase_flow.gd`) | flows / shooting dock | n/a (AI stages only for a human defender; Godot parity) |
| USE_FIGHT_REROLL (Command Re-roll at a staged pause) | staged.ts | **new** `fight-staged-flow` (CP, once per phase, wrong stage) | flows | n/a (Godot: no re-roll on the AI's dice) |
| APPLY_MELEE_SAVES (overlay summary) / ALLOCATE_SAVES path | staged.ts | **new** `fight-staged-flow` (port of `test_melee_defender_allocation_11e.gd` phase part, and the default-settings defender path); `damage-allocate-saves` (batch) | flows / interact (Z2 Phase 5 manual allocation) | fight.ts fallback: see **AI-1** |
| CONSOLIDATE / END_CONSOLIDATION (12.07-12.08) | flow.ts | gut-ports `global_consolidation`, `consolidate_objective_choice`; R-CF; R-CX | flows / interact / dialogs | fight.ts, move/consolidate.ts |
| END_FIGHT / SKIP_UNIT (p.74 pass) | flow.ts | R-CF; R-CX; `fight-no-targets-autoend`; turn-timer test | dialogs / forms | fight.ts, driver |
| USE / DECLINE_EPIC_CHALLENGE | flow.ts | gut-ports `test_epic_challenge` (4 tests); R-CX (occurs) | flows / dialogs / prompt | reactive |
| USE / DECLINE_COUNTER_OFFENSIVE | flow.ts, actions.ts | gut-ports `test_counter_offensive` (3); `fight-counter-offensive-offer`; R-CX (occurs) | flows / dialogs / prompt | reactive/charge-fight.ts |
| SWEEPING_ADVANCE / DECLINE (Custodes) | flow.ts | **G-FIGHT** `sweeping_advance` (an over-range move refused, then a legal move) and `sweeping_advance_declined`; hook-level `custodes-abilities-enhancements` | ui-kit codex/custodes + dialogs | fight.ts |
| ACROBATIC_ESCAPE / DECLINE (Callidus) | flow.ts | **G-FIGHT** `acrobatic_escape` (D6 roll, over-range refused, legal move) and `acrobatic_escape_declined` | dialogs | fight.ts |
| BATCH_FIGHT_ACTIONS | staged.ts | **new** `ork-fight-godot-ports` E (held BATCH pausing at `enemy_targets_unit_fight`, resume) and `custodes-fight-godot-ports` G | **none**: the board sends the sub-actions one at a time (fine) | n/a |
| USE_STRATAGEM (fight stratagems through the phase) | flow.ts | R-CX; G-STRAT | flows (windows) | window decider |
| HEROIC_INTERVENTION / END_CHARGE in FIGHT | index.ts: refused / no-op, as Godot | `charge-*` | n/a | n/a |

## 2. Prompts and windows

| Godot prompt / window | Engine | Tests | UI (Z2) | AI |
|---|---|---|---|---|
| `fight_selection_required` | decision `fight_selection` | R-CF; **new** cancel test (re-offer) | list | reactive |
| `pile_in_step_required` / `consolidation_step_required` | decisions `pile_in` / `consolidate` | gut-ports | dialogs | fight.ts |
| `saves_required` (melee) | decision `saves` | **new** staged-flow; gut-ports `enemy_swing_staged` | flows (Phase 5) | fallback (AI-1) |
| `fight_stage_paused` (hits / wounds / complete) | result `staged_pause` + `attacks_resolved` event | **new** staged-flow | flows | n/a |
| `epic_challenge_opportunity` / `counter_offensive_opportunity` | decisions | gut-ports | prompt | reactive |
| `sweeping_advance_available` / `acrobatic_escape_available` | decisions | see §1 | dialogs | fight.ts |
| windows `fight_phase_start` / `unit_selected_to_fight` / `enemy_targets_unit_fight` / `enemy_has_fought` / `unit_has_fought` / `fight_phase_end` | flow.ts resumes | R-CX (when they occur); `fight-codex-sites`; **new** Ork GUT port E/H/H2/I and Custodes GUT port B/G/H (the real windows through dispatch) | flows (pending-window prompt) | window decider |
| Custodes step-unit (`cus11e_step_unit_ready`: Lightning Wrath / Emperor's Domain) | codex_reactive_move | **new** Custodes GUT port J / K | ui-kit custodes | AI4 / AI2 |
| `fight_move_info` (SM WIND-SWIFT EVASION panel query, `FightPhase.gd:64`) | preview `fightReactiveMoveInfo` (**UI-1 fixed**) | `fight-reactive-move-info`; sm11e-stratagems-a F | Z2 told | n/a |

## 3. Melee keywords (RulesEngine `_resolve_melee_assignment*`)

Every keyword query of Godot's melee functions has its engine call in `attack/melee.ts`:
LETHAL HITS, SUSTAINED HITS, DEVASTATING WOUNDS, PRECISION (+ Epic Challenge), LANCE,
TWIN-LINKED, ANTI-x (critical wound threshold), critical-hit-on effects, PSYCHIC, TORRENT,
the hit / wound modifier effects, plus-attacks effects, Xenos Hunter.
- ANTI in Godot's melee function is only a log line; the rule is applied through
  `get_critical_wound_threshold`.
- EXTRA ATTACKS is 10e-only (`edition < 11`); the engine has it as false.

Tests: R-CF / R-CX (melee resolution at every hash point), `effects-modifiers-goldens`,
`rules-kernels`, the weapon-keyword tests (precision 27 files, lethal 27, sustained 22,
devastating 19, twin 26, lance 14, anti 11).

## 4. Orks fight rules

| Rule | Godot | Engine | Tests | UI | AI |
|---|---|---|---|---|---|
| Waaagh! melee bonus (+1 A, army rule) | RulesEngine melee | melee.ts `waaaghMeleeBonus` | R-CX (occurs); ork-army-rules-11e | passive | command phase (AI4) |
| Get Stuck In / Displays of Savagery / Mob-handed Brutality [SUSTAINED HITS 1] | OrkDetachments11e:405 `melee_sustained_hits` | codex/orks/detachments.ts | ork-detachments-11e | passive | passive |
| Mob-handed Brutality [LETHAL HITS] after a charge | :425 `melee_lethal_hits_source` | detachments.ts | ork-detachments-11e | passive | passive |
| 'Ard as Nails | :676-679 | detachments.ts + orks/phases/fight.ts | ork-detachments-11e | passive | passive |
| Fight On Death (TATD, CRAZED RAMPAGE, ORKS IS NEVER BEATEN) | FightPhase `_ork11e_fod_*` | kill.ts + orks/phases/fight.ts | ork-stratagem-gut-ports G; ork-phase-code; **new** `ork-fight-godot-ports` E (32 checks + per-roll 4+), F (25: CRAZED RAMPAGE, riled-up modifiers, intercept once, removal at end / exit, kill counted once, ALLOCATE_SAVES intercept) | flows | AI-owned Godot checks not in the engine: **AI-2** |
| MOW 'EM DOWN / UNBRIDLED CARNAGE / ARMED TO DA TEEF | OrkStratagems | codex/orks/stratagems | ork-stratagem-gut-ports B/C/D; G-STRAT; **new** `ork-fight-godot-ports` J (MOW 'EM DOWN offered to the AI, AI score) | windows | window decider |
| KEEP IT RUNNIN' / INSTINCTIVE HUNTERS | OrkCodexFight | codex/orks/stratagems | **new** `ork-fight-godot-ports` H (21, incl. `ai_score`), H2 host path (5), I (13); fight-codex-sites | windows | window decider; AI-owned checks: **AI-2** |
| fight_start_window_entries / on_unit_has_fought / on_phase_end | :1126 / :1313 / :1320 | flow.ts + orks/detachments.ts | **new** `ork-fight-godot-ports` I / F (end-of-phase removal); ork-detachments-11e | n/a | n/a |
| Enhancements (anti threshold, ork6 melee mods), Klankin' Klaws, Taktik, Bionik Workshop, Ded Glowy Ammo, Try Dat AP2 | RulesEngine melee | melee.ts | ork-enhancements-11e, ork-abilities-11e | passive | passive |

## 5. Custodes fight rules

| Rule | Godot | Engine | Tests | UI | AI |
|---|---|---|---|---|---|
| Ka'tah stances (melee_hit_effects, Rendax LETHAL HITS) | CustodesKatah:532/540 | custodes/katah.ts | custodes-family-goldens; R-CX (occurs) | command-phase pick | AI4 |
| Fights First (detachment) | CustodesDetachments:669 | custodes/index.ts | custodes-family-goldens; movement-fight-goldens | passive | passive |
| Pile-in / consolidation cap, Unstoppable Destroyer any-mode consolidation | :718, :2879 | custodes/index.ts + fight-moves.ts | custodes-army-rules; family + movement-fight goldens | interact | move/consolidate |
| Sweeping Advance (CustodesAbilities:727) | | flow.ts + custodes/index.ts | hook-level custodes-abilities-enhancements (4 candidate checks); S-Y6 (weak); the SWEEPING_ADVANCE move itself: **T-1** | ui-kit custodes | fight.ts |
| 11 FIGHT-group stratagems (Blademastery, Grim, Avenge, Bearers, Slayers, Duty unto Death, Shield of Honour, Indomitable, Lightning Wrath, Emperor's Domain, Honoured Interred) | CustodesCodexFight | custodes/stratagems | G-STRAT (all 11); `custodes-stratagems-godot-ports` (Indomitable); **new** `custodes-fight-godot-ports` A-H, J-L (11 tests, 128 checks + per-roll: real SELECT_FIGHTER / BATCH / windows / pile-in & consolidate step-unit, melee A/B per stratagem); M (AI decider paths, 10 checks) in `ai/test/custodes-fight-ai-godot-port.test.ts` | windows / step-unit prompts | window decider; M: AI decider + `cus11eAiStepSelect` pass |

## 6. Gaps

| kind | count | ids | status |
|---|---|---|---|
| Engine | 5 | E-1 … E-5 | all fixed, each with a Godot oracle (E-2 landed with the board / ui-kit fixes; E-5 is Z1's) |
| UI → Z2 | 1 | UI-1 | the engine entry point added; Z2 told |
| AI → AI2 | 2 | AI-1, AI-2 | AI-1 kept as GODOT DEFECT AI2-F3; AI-2 ported (AI2) |
| Test-only | 0 | T-1, T-2 | closed by G-FIGHT |

### Engine (fixed, with Godot oracles)
- **E-1** APPLY_MELEE_SAVES with an 11e overlay summary (`is_allocation_11e`) now does what
  Godot's `_process_apply_melee_saves` (FightPhase.gd:2270-2290) does:
  - pays the defender's save Command Re-roll (`_apply_defender_save_command_reroll`, :2212);
  - normalizes the save dice;
  - writes the log line.

  Oracles: `fight-staged-flow` (port) and G-FIGHT `apply_melee_saves_summary_command_reroll`
  (Godot's own summary).
- **E-2** landed (2c422e20). `engine/windows/queue.ts` validateWindowAction treats a missing
  `context` as an empty dict, like Godot's `action.get("context", {})` (BasePhase.gd:835-875). A
  USE whose target has a secondary choice is refused without `context.secondary_id`:
  "<name> needs a <kind> choice".
  - Oracle: G-FIGHT `flyin_headbutt` / `victory_before_death`. Godot refuses the try without the
    choice and accepts the one with it.
  - Landed with the UI sides that send the choice: ui-kit Y5 ad243fc4 (in 6d5d55a0) and board Z2
    ea004914 (in 44d20fcd). Z2's bare-USE refusal assertion is in board flows.test.ts.
- **E-3** SWEEPING_ADVANCE / ACROBATIC_ESCAPE stored the movement's doubles. Godot builds a
  `Vector2` (float32) first. The stored positions are now float32-rounded.
  - Oracle: G-FIGHT `sweeping_advance` / `acrobatic_escape`.

### UI → Z2
- **UI-1** fixed on the engine side: `fightReactiveMoveInfo(ctx, state, positions)` in
  `@w40k/engine/phases/fight` = FightPhase.ork11e_reactive_move_info, the WIND-SWIFT EVASION
  panel's query. The board panel is Z2's.

### AI → AI2
- **AI-1** kept: GODOT DEFECT AI2-F3 (claude/w40k-ai2-charge-fight 4bdc66e11).
  - `ai/src/phases/fight.ts:74-78` answers a pending APPLY_MELEE_SAVES with
    `save_results_list: []`, as Godot's `AIDecisionMaker.gd:20423-20433` does. An empty summary
    list applies no damage.
  - Pinned in `ai/test/fight-unit.test.ts`; listed in `.llm/godot-defects-copied.md`.
- **AI-2** ported: `ai/test/ork-fight-ai-godot-port.test.ts` (AI2 de553502f).
  - All 7 AIPlayer / AIDecisionMaker checks of `test_ork_codex_fight.gd` H and J pass, mutation-checked.

### Detachments
- Every Orks / Custodes detachment that has a Fight-phase stratagem now has at least one of them
  checked against Godot:
  - in the live phase, by the Godot tests (run in Godot), or
  - by G-FIGHT (Bully Boyz, Flyboyz, Runt Swarm, Grav-Assault Force, Emperor's Chosen).
- Detachments with no Fight-phase stratagem:
  - Custodes: Aquilan Shield, Solar Watch, Lions of the Emperor (shooting only).
  - Orks: Kult of Speed, Madcap Meks, Shoota Boyz, Taktikal Brigade, Wreckas.
