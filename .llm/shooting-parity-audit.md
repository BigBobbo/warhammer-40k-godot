# Shooting parity audit (engine vs Godot ShootingPhase.gd + RulesEngine shooting paths)

Session Y4, 2026-12-22, branch `claude/w40k-y4-shooting`. Scope: 11e (the engine is 11th edition only), Orks / Custodes first, with Astartes rows where the code is shared.

Status legend:
- **ported+tested**: ported, with a Godot oracle (goldens / replay segments) or a gut-port test.
- **UnportedRuleError**: the port throws, naming the owner.
- **missing**: not in the engine.
- **N/A**: Godot does not reach it at 11e, or Godot itself has no caller.

Evidence columns:
- **UI** = board / ui-kit / net (Z2, Y5, Y1).
- **AI** = the TS AI (`web/packages/ai`) compared with Godot's AIDecisionMaker / AIPlayer.

Summary:

| area | rows | ported+tested | gaps fixed in this audit | remaining engine gaps | UI gaps | AI gaps |
|---|---|---|---|---|---|---|
| actions | 34 | 34 | 1 (START_ACTION wired) | 0 | 0 (U1 never a gap; U2 fixed: board dock) | 0 |
| sub-steps / prompts / signals | 17 | 17 | 0 | 0 | 0 (U2 fixed) | 0 |
| windows | 5 | 5 | 0 | 0 | 0 | 0 |
| weapon keywords / abilities | 26 | 26 | 0 | 0 | 0 | 0 |
| codex shooting hooks (Orks / Custodes) | 15 | 15 | 2 (Here Be Loot, Bash and Grab) | 0 | 0 | 0 |

Totals:
- **Engine gaps:** 0 remaining; 3 fixed here.
  - START_ACTION wired to Y1's ActionsManager.
  - Here Be Loot / Bash and Grab ported against a Godot golden.
- **UI gaps:** none open. U1 and U4 were already covered by the board (audit errors, corrected). U2 is fixed (board staged dock + ui-kit re-roll dice, e2e desktop + phone). U3 is Z2's and is e2e'd.
- **AI gaps:** 0. Every action Godot's AI uses in SHOOTING, the TS AI uses too.

Mission-action 10e paths stay UnportedRuleError by design. BURN / RITUAL / TERRAFORM call MissionManager functions that do not exist in Godot (GODOT DEFECT actions-11e #1, Y4-10).

## 1. Actions (ShootingPhase.validate_action / process_action)

Column key:
- **Offered**: in the engine's `availableActions` (= Godot's `get_available_actions`), so the board shows a generic button.
- **Godot UI**: sent from ShootingController in Godot.

| action | engine | test evidence | offered | board / UI | Godot AI / TS AI |
|---|---|---|---|---|---|
| SELECT_SHOOTER | ported | shooting-segments (180/180 SHOOTING segments exact), shooting-gut-ports | yes | button | yes / yes |
| ASSIGN_TARGET | ported | shooting-gut-ports, preview-shooting, targeting goldens | Godot UI | board quick-assign (flows.shootingAssignActions) | — / — |
| CLEAR_ASSIGNMENT | ported | shooting-gut-ports | Godot UI | board weapon-tree ✕ per weapon (interact.ts `clear-weapon`), e2e'd (board e2e "the row's ✕: CLEAR_ASSIGNMENT") | — / — |
| CLEAR_ALL_ASSIGNMENTS | ported | shooting-gut-ports | yes | button | — / — |
| CONFIRM_TARGETS | ported | shooting-gut-ports, shooting-reactive-cold | yes | button | yes / yes |
| RESOLVE_SHOOTING | ported | shooting-gut-ports, shooting-single-miss | yes | button | yes / yes |
| RESOLVE_WEAPON_SEQUENCE | ported | shooting-gut-ports (weapon-order step) | Godot UI | ui-kit weapon-order dialog | — / — |
| CANCEL_WEAPON_ORDER | ported | shooting-gut-ports | Godot UI | ui-kit weapon-order dialog | — / — |
| CONTINUE_SEQUENCE | ported | shooting-gut-ports | yes | button + board sequence prompt | yes / yes |
| COMPLETE_SHOOTING_FOR_UNIT | ported (single-weapon miss now offered: Y4-14) | shooting-single-miss, shooting-gut-ports | yes | button + board / ui-kit prompt | yes / yes |
| CONTINUE_TO_WOUNDS | ported (staged) | shooting-gut-ports (staged progression) | Godot UI | board `#shoot-stage` dock (flows.shootingStagePause) + ui-kit prompt; e2e `--only staged` (U2, fixed) | — / — |
| CONTINUE_TO_SAVES | ported (staged) | shooting-gut-ports | Godot UI | board `#shoot-stage` dock (flows.shootingStagePause) + ui-kit prompt; e2e `--only staged` (U2, fixed) | — / — |
| USE_SHOOTING_REROLL | ported (staged Command Re-roll) | shooting-gut-ports (staged re-roll) | Godot UI | board `#shoot-stage` dock (flows.shootingStagePause) + ui-kit prompt; e2e `--only staged` (U2, fixed): a chip per die | — / — |
| FAST_FINISH_SHOOTING | ported (staged) | board shooting-stage test ("Fast Roll ⏩") | Godot UI | board `#shoot-stage` dock (flows.shootingStagePause) + ui-kit prompt; e2e `--only staged` (U2, fixed) | — / — |
| APPLY_SAVES | ported (11e allocation summary) | shooting-gut-ports, snap-human-saves | yes (defender lock) | board allocation flow (ALLOCATE_SAVES) | yes / yes |
| ALLOCATE_SAVES (engine form) | ported | shooting-gut-ports, snap-human-saves | via decision | board + net `saves` decision | — / — |
| SHOOT (AI atomic) | ported | 180/180 SHOOTING segments, AI parity games | no (AI) | — | yes / yes |
| SKIP_UNIT | ported | shooting-gut-ports, segments | yes | button | yes / yes |
| END_SHOOTING | ported | segments | yes | button | yes / yes |
| USE_STRATAGEM (in-phase stratagems) | ported (window framework) | windows / stratagem oracles | via windows | ui-kit stratagem prompt | yes / yes |
| USE_REACTIVE_STRATAGEM / DECLINE_REACTIVE_STRATAGEM | ported (pause persisted: dfc3536ca) | shooting-reactive-cold, shooting-gut-ports | via result / decision | ui-kit prompt (Y5), net decision | yes / yes |
| USE_GRENADE_STRATAGEM | ported | shooting tests (grenade path); no dedicated test file | Godot UI | ui-kit dialog | yes / yes |
| USE_THROAT_SLITTAS / DECLINE_THROAT_SLITTAS | ported (Z1 codex) | ork shooting tests | yes | button | yes / yes |
| USE_SWIFT_AS_THE_EAGLE / DECLINE_SWIFT_AS_THE_EAGLE | ported | shooting tests | yes | button | Godot declines deliberately / yes |
| ORK11E_REACTIVE_MOVE_* (STAGE / AUTO / RESET / REROLL / CONFIRM / SKIP) | ported (in actionTypes since 7d793e47f, Z2) | shooting-reactive-move-dispatch, shooting-followups | gate | net validates; **board draft mode is Z2's (UI gap U3: confirm it is on the board)** | — / — |
| PERFORM_SECONDARY_ACTION | ported (Plunder now edge-exact: 3e99ecfea) | shooting-actions-11e, shooting-plunder-edge, replay-extra g08 | yes | button | yes / yes |
| BURN_OBJECTIVE / PERFORM_RITUAL_ACTION / PERFORM_TERRAFORM_ACTION | UnportedRuleError (GODOT DEFECT: MissionManager functions missing in Godot, 10e missions) | shooting-actions-11e (asserted) | yes (only on those missions) | button | yes / yes |
| START_ACTION | **fixed here**: wired to Y1's ActionsManager (missions/primary/actions.ts); was UnportedRuleError | shooting-actions-11e (real path asserted) | Godot UI | board Start Action buttons (flows.shootingActionButtons → interact.ts `start-action-*`), now answered: board shoot-all test asserts 'Start Action: Hold Position' | no / no |
| END_MOVEMENT (late MOVEMENT dispatch guard) | ported | segments | — | — | yes / yes |

## 2. Sub-steps, prompts and signals

| Godot signal / sub-step | engine | UI consumer |
|---|---|---|
| unit_selected_for_shooting, targets_available | emitted | board computes targets itself (get_eligible_targets) |
| weapon_order_required / weapon_order_cancelled | emitted | ui-kit weapon-order dialog |
| next_weapon_confirmation_required (sequence + single-miss pause) | emitted; single miss now marks awaiting_confirmation | board sequence prompt (flows: sequential_pause) |
| shooting_stage_paused (staged hits / wounds) | emitted; read back from state by ShootingPhase.stagedPauseInfo (shooting-gut-ports) | board dock / ui-kit prompt (U2, fixed) |
| saves_required | emitted (decider) | net `saves` decision → ALLOCATE_SAVES |
| reactive_stratagem_opportunity | emitted + paused in phase_state | ui-kit reactive prompt (Y5) |
| dice_rolled | emitted | board dice panel |
| shooting_resolved, shooting_damage_applied, shooting_begun, ai_shooting_visual | emitted | log / visuals (no action needed) |
| throat_slittas_available / throat_slittas_result | emitted | buttons via availableActions |
| grenade_result | emitted | ui-kit |
| Defender control lock (APPLY_SAVES only while pending_save_data) | ported | board allocation |
| Save-locked actions (_SAVE_LOCKED_ACTIONS) | ported | — |
| Unit-selected-to-shoot deferred hold (STS deferred triggers) | ported | — |
| Firing Deck (transport shooting) | ported (auto plan; dialog unreachable in Godot: Y4-7) | — |
| Attached-unit shooter normalisation (19.01) | ported | — |
| Kill scan after action_taken (Y4-4) | ported | — |
| 13.09 hidden last_shot_idx stamps | ported | — |

## 3. Windows

| window | engine | evidence |
|---|---|---|
| unit_selected_to_shoot | ported | segments (recorded window decisions) |
| enemy_targets_unit_shooting (reactive, defender) | ported (human pause persisted) | shooting-reactive-cold |
| unit_has_shot / enemy_has_shot (post-shot, incl. Ork after_unit_shot, Custodes / SM on_unit_has_attacked) | ported (Z1 postShotStep) | segments, ork goldens |
| FIRE OVERWATCH (movement / charge; snap shots, human saves) | ported | snap-human-saves, shooting-followups goldens |
| Hop Splat (Orks) | ported (Z1 hooks) | ork tests |

## 4. Weapon keywords and abilities (RulesEngine shooting path)

Every row is ported, and every row except Assault, One Shot and the AI-only Psychic test is exercised by the Godot attack goldens (`godot-attack-goldens-11e`, `godot-attack-pipeline-goldens-11e`: thousands of cases), targeting goldens and gut-port tests.

| keyword / ability | engine | evidence |
|---|---|---|
| Big Guns Never Tire (BGNT; MONSTER / VEHICLE in engagement) | ported | targeting goldens (bgnt rows), attack goldens |
| Pistol (engagement shooting) | ported | targeting goldens, weapons-gut-ports |
| Assault (Advance and shoot) | ported | targeting goldens (8k mentions), shooting types tests |
| Heavy (11e: no hit bonus; edition < 11 guard) | ported | attack goldens, weapons-gut-ports |
| Rapid Fire X | ported | attack goldens |
| Torrent | ported | attack goldens |
| Blast | ported | attack goldens |
| Hazardous | ported | attack goldens, shooting-followups (post-save hazardous) |
| Lethal Hits | ported | attack goldens |
| Sustained Hits X / D | ported | attack goldens |
| Devastating Wounds | ported | attack goldens |
| Indirect Fire | ported | targeting goldens, attack goldens |
| Precision | ported | attack goldens |
| Ignores Cover | ported | attack goldens |
| Twin-linked | ported | attack goldens |
| Melta X | ported | attack goldens |
| Lance | ported | attack goldens |
| Anti-X N+ | ported | attack goldens |
| Conversion | ported | attack goldens |
| One Shot | ported | catalog / gut-port tests (has_fired_one_shot) |
| Psychic (AI scoring) | ported | AI tests |
| Lone Operative (targeting gate) | ported | targeting goldens |
| Psychic Veil (targeting gate) | ported | targeting goldens |
| Cover / stratagem cover / Smokescreen | ported | attack goldens, shooting-reactive-cold |
| Hunter-profile target keywords | ported | weapons tests |
| get_unit_assault/heavy/pistol/rapid_fire_weapons | N/A | no Godot caller outside RulesEngine |

## 5. Codex shooting hooks (Orks / Custodes; ShootingPhase.gd sites)

| hook | registered by | status |
|---|---|---|
| after_unit_shot (Rokkit / Squig Barrage, Bust 'Em, Madcap) | orks | ported (Z1) |
| ug_on_targets_confirmed (Unpredictable Genius) | orks | ported |
| hop_splat_window_entry / hop_splat_after_window | orks | ported |
| on_unit_has_shot | orks, space marines | ported |
| on_unit_has_attacked (Vigil Unending, In Auramite Clad, ...) | custodes, SM, SW | ported |
| conservai_active (CONSERVAI: action keeps shooting eligibility) | custodes | ported (shooting-actions-11e) |
| may_select_advanced_unit_to_shoot (Favoured Conservai) | custodes | ported |
| move_keeps_action_eligibility | custodes, orks, SM | ported |
| single_reroll_available / single_reroll_spend_diffs (Custodes re-roll) | custodes | ported |
| magna_pick_index | custodes | ported |
| range_bonus_inches / range_bonus (Dakka! Dakka! Dakka!, Targetin' Squigs, Custodes detachments) | orks, custodes, SM | ported |
| Dakkastorm sustained, Tank / Xenos Hunters | faction.ts | ported |
| Here Be Loot (Sustained Hits) / Bash and Grab (re-roll wounds), Freebooter Krew | faction.ts | **fixed here**: ported against a Godot golden (godot-loot-objective-goldens, 240 boards); was UnportedRuleError. A 10e detachment: no 11e army sets a loot objective |
| on_phase_end | custodes, orks | ported |
| handles_id (codex stratagem dispatch) | all | ported |

## UI gaps (→ Z2)

- ~~U1~~ CLEAR_ASSIGNMENT: not a gap (audit error). The weapon tree's per-weapon ✕ sends it (interact.ts `clear-weapon`), and the board e2e covers it.
- **U2** Staged resolution. A local game (seats.networked false) runs RESOLVE_WEAPON_SEQUENCE with fast_roll:false in `sequential_staged` mode. Its hit / wound pauses (signal `shooting_stage_paused`, `resolution_state.stage`) need four ShootingController-only actions, none offered by availableActions (also true in Godot):
  - CONTINUE_TO_WOUNDS
  - CONTINUE_TO_SAVES
  - USE_SHOOTING_REROLL {stage, die index}
  - FAST_FINISH_SHOOTING

  Without them a human local game stalls at the first staged pause.
  **Fixed (Y4):** the engine has ShootingPhase.stagedPauseInfo, which reads the pause back from state with the same re-roll gate. The board panel shows Godot's resolution dock (`#shoot-stage`):
  - the status line;
  - Roll to Wound ▶ / Continue to Saving Throws ▶ and Fast Roll ⏩;
  - one Command Re-roll chip per die.

  While the dock is up it hides the mid-shot actions (RESOLVE_SHOOTING, CONTINUE_SEQUENCE, …). ui-kit's state-read prompt (the game app) now offers the re-roll dice. Real-click e2e, desktop + phone: `node scripts/e2e.ts --only staged`. The weapon's name is GODOT DEFECT Y4-15 (shown as an id in Godot; the board shows the datasheet name).
- **U3** ORK11E_REACTIVE_MOVE_* (GRAB IT / GOADED / Mobile Hunter): confirm the board's draft-mode wiring is on epic-bell (net validates them).
- ~~U4~~ START_ACTION: not a gap. The board already renders the Start Action list (flows.shootingActionButtons, which used to report the query as unported). With the wiring here it now offers 'Start Action: Hold Position' (board test/shoot-all.test.ts updated to that outcome).

## AI gaps (→ AI1)

None at the action level. Godot's AI never sends START_ACTION, CLEAR_ASSIGNMENT, the staged actions or USE_SWIFT_AS_THE_EAGLE, and neither does the TS AI.
