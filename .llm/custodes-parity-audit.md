# Adeptus Custodes (11e) — parity audit vs Godot

Session Z4, 2026-12-23, on claude/w40k-z4-custodes-stratagems (= epic-bell cp6 3cfd2fd2b + Z4).
Board / ui-kit columns against Z2's head c791c68f (claude/w40k-z2-ork-stratagems: Z4 board patches A + B, z3c merged).

**Scope** — every Custodes rule Godot implements (40k/scripts/codex/custodes/*.gd):
41 codex stratagems (CustodesCodex{Fight,Shooting,Movement,Other}.gd IDS), 36 datasheet / wargear abilities (CustodesAbilities.DISPLAY),
6 ka'tah stances + 5 other army rules (CustodesKatah.gd), 29 enhancements (CustodesEnhancements.ENHANCEMENTS),
13 detachment rules (CustodesDetachments.RULE_NAMES) — **130 rows**.

## Summary

| | count |
|---|---|
| rows | 130 |
| engine: ported | 130 |
| engine gaps | 0 (E1, the phase_end window, 3 rows: fixed by Z3 7713b3ca3, verified on cp6 3cfd2fd2b; E2, ability cards ignoring offers_suppressed: fixed by Z4 dc804d7e7) |
| board / UI gaps | 0 (U1 pile-in / consolidation route ×2: Z2 290e43b2; U2 Sweeping Advance drag: Z2 b8fe9da5; U3 objective tap: Z2 699e0e51 — on Z2's branch, wave 8) |
| board / UI pending a merge | 0 |
| AI gaps | 0 (A1 Arae-Shrike in the AI's reserves placement: AI3 b79c578ba, wave 8) |

How the engine column was established (not by eye):
- **Functions** — every `static func` of the 10 Godot Custodes scripts (520 functions) has a TS counterpart by name, except Godot-only plumbing (`_toast`, `_uam`, `_event_log`, `enabled`, autoload getters) and helpers inlined at their call site (`_mark_battle_use` = `markOncePerBattleUsed`, `_group_selected_to_fight` / `_eligible_to_fight` = the deps `group_selected_to_fight` / `group_eligible_to_fight`, `key_in_group` = `groupHas`, `spend_single_reroll` = the shooting resolver's single-reroll spend).
- **Hooks** — all **108** engine->codex hooks whose Godot implementation is a Custodes script (hook-sites.generated.ts) are registered by the Custodes module and called from engine code (script: `HOOK_SPECS` impls vs `registerCodexModules().sources`, and a call-site reference per hook). One false positive (`player_detachments`: FactionAbilityManager calls ArmyDetachments11e's, not the Custodes one).
- **Windows** — every window id a Custodes card or ka'tah rides is opened by the TS phases, except **phase_end** (E1).
- **UnportedRuleError** — none on a Custodes path (only the generic `ctx.data.loadout` / CommandPhase services requirements).

Evidence legend: **G** = Godot stratagem goldens (export_custodes_stratagem_goldens.gd: 68 samples × validate / eligible_targets / ai_kind+ai_score / apply; "eligible N" = offers with targets), **F** = family goldens (hook answers on 68 samples, every ability / enhancement / rule poked in — count of answers naming the item), **P** = phase follow-up goldens, **T** = TS tests naming it, **S** = Godot scenarios / tests naming it (40k/tests), **R** = recorded games whose stream names it.

### Stratagems (41)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | PSY-CHAFF VOLLEY | Null Maiden Vigil; unit_has_shot; 1 CP | ✅ ported | G 37/68 samples (eligible 562, apply 278, ai 562); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; unit secondary (z3c ui-kit secondaryOptions; board tap on the unit) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 2 | PURGATION SWEEP | Null Maiden Vigil; unit_selected_to_shoot; 1 CP | ✅ ported | G 21/68 samples (eligible 52, apply 80, ai 52); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; variant buttons | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 3 | ANATHEMA BLADEMASTERY | Null Maiden Vigil; unit_selected_to_fight; 1 CP | ✅ ported | G 37/68 samples (eligible 562, apply 272, ai 562); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; variant buttons | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 4 | DUTY UNTO DEATH | Auric Champions; enemy_targets_unit_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 5 | GILDED CHAMPION | Auric Champions; phase_active; 1 CP | ✅ ported | G 68/68 samples (eligible 0, apply 105, ai 1444); T codex-framework, custodes-stratagem-goldens; S 3 | no window: ui-kit Stratagems panel (USE_STRATAGEM, every phase accepts it); the standalone board has no stratagem panel (kit mode has it) | yes: S-panel scoreFactionStratagemUse -> codex ai_score |
| 6 | FURY OF THE EMPEROR | Lions of the Emperor; unit_declares_charge; 1 CP | ✅ ported | G 38/68 samples (eligible 139, apply 126, ai 139); T custodes-stratagem-goldens; S 2; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 7 | UNLEASH THE LIONS | Lions of the Emperor; command_phase_active; 1 CP | ✅ ported | G 68/68 samples (eligible 0, apply 31, ai 1444); T codex-framework, custodes-stratagem-goldens; S 3; R 17 | Command action USE_UNLEASH_THE_LIONS {unit_id} in available actions: the board lists it as a unit action (not e2e-tested on the board) + ui-kit prompt (z3c, g28 test) | yes: ai command.ts (AIDecisionMaker :6502) |
| 8 | VIGIL UNENDING | Lions of the Emperor; enemy_targets_unit_shooting, enemy_targets_unit_fight; 2 CP | ✅ ported | G 60/68 samples (eligible 1068, apply 306, ai 1068); S 2; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 9 | UNSTOPPABLE MOMENTUM | Might of the Moritoi; unit_selected_to_move, unit_declares_charge; 1 CP | ✅ ported | G 37/68 samples (eligible 1824, apply 212, ai 1824); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 10 | HONOURED INTERRED | Might of the Moritoi; phase_active; 1 CP | ✅ ported | G 68/68 samples (eligible 3116, apply 60, ai 32840); T codex-framework, custodes-stratagem-goldens; S 3 | no window: ui-kit Stratagems panel (as GILDED CHAMPION) | yes: S-panel scoreFactionStratagemUse -> codex ai_score |
| 11 | UNCEASING ONSLAUGHT | Might of the Moritoi; unit_ended_advance_move; 1 CP | ✅ ported | G 37/68 samples (eligible 456, apply 191, ai 456); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 12 | INDOMITABLE GUARDIANS | Shadowkeepers; enemy_has_fought; 1 CP | ✅ ported | G 0/68 samples (eligible 0, apply 0, ai 0); T custodes-stratagem-goldens, custodes-stratagems-godot-ports; S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 13 | NO ESCAPE | Shadowkeepers; enemy_ended_move; 2 CP | ✅ ported | G 36/68 samples (eligible 96, apply 122, ai 160); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; follow-up charge auto-resolved by the engine | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 14 | GRIM RESPONSIBILITY | Shadowkeepers; unit_selected_to_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 870, apply 364, ai 870); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 15 | SUPERHUMAN FOCUS | Guardians of the Throne; phase_end; 1 CP | ✅ ported (E1 fixed: the phase_end window, Z3 7713b3ca3, in cp6; cus11e-phase-end-window test: g68 strict) | G 58/68 samples (eligible 72, apply 196, ai 312); S 5 | phase_end window card: ui-kit prompt; used through a real click in the game-app e2e (apps/game/e2e/custodes.ts, desktop + phone) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 16 | SHIELD OF HONOUR | Guardians of the Throne; fight_phase_start; 1 CP | ✅ ported | G 42/68 samples (eligible 64, apply 178, ai 207); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 17 | UNLIMITED ENDURANCE | Guardians of the Throne; unit_ended_advance_move; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 18 | SWIFT AS THE EAGLE | Guardians of the Throne; enemy_ended_move; 1 CP | ✅ ported | G 23/68 samples (eligible 204, apply 140, ai 376); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; + reactive normal move: board reactive-move panel (Z2 e2e, cus11e_c5_reactive) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 19 | IN AURAMITE CLAD | Guardians of the Throne; enemy_targets_unit_shooting, enemy_targets_unit_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 1792, apply 396, ai 1792); S 5 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 20 | PRIME TARGET | Guardians of the Throne; unit_selected_to_shoot; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 21 | AVENGE THE FALLEN | Honoured Companions; unit_selected_to_fight; 1 CP | ✅ ported | G 19/68 samples (eligible 73, apply 69, ai 73); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 22 | EMPEROR'S DOMAIN | Honoured Companions; unit_selected_to_consolidate; 1 CP | ✅ ported | G 35/68 samples (eligible 422, apply 214, ai 422); S 2 | U1 fixed (Z2 290e43b2): CUS11E_SELECT_CONSOLIDATION_UNIT routed — window prompt | yes: routes CUS11E_SELECT_* (ai fight.ts, _cus11e_ai_step_select) + ai_score |
| 23 | SWIFT AS THE EAGLE | Honoured Companions; enemy_ended_move; 1 CP | ✅ ported | G 23/68 samples (eligible 204, apply 140, ai 376); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; + reactive normal move (board panel) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 24 | AT SPEAR'S LENGTH | Solar Watch; unit_selected_to_move; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 25 | GRAVIMETRIC GRENADE | Solar Watch; charge_phase_start; 1 CP | ✅ ported | G 50/68 samples (eligible 78, apply 300, ai 330); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; unit secondary (z3c ui-kit secondaryOptions; board tap on the unit) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 26 | INEXORABLE | Solar Watch; unit_selected_to_move; 1 CP | ✅ ported | G 68/68 samples (eligible 2700, apply 398, ai 2700); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 27 | IMPENETRABLE BASTION | Emperor’s Chosen; movement_phase_end; 1 CP | ✅ ported (E1 fixed: the phase_end window, Z3 7713b3ca3, in cp6; cus11e-phase-end-window test: g68 strict) | G 48/68 samples (eligible 78, apply 304, ai 440); S 2 | phase_end window card; objective secondary: buttons + objective-marker tap (U3 fixed, Z2 699e0e51) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 28 | IN AURAMITE CLAD | Emperor’s Chosen; enemy_targets_unit_shooting, enemy_targets_unit_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 1792, apply 396, ai 1792); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 29 | SUPERHUMAN FOCUS | Emperor’s Chosen; phase_end; 1 CP | ✅ ported (E1 fixed: the phase_end window, Z3 7713b3ca3, in cp6; cus11e-phase-end-window test: g68 strict) | G 58/68 samples (eligible 72, apply 196, ai 312); S 2 | phase_end window card (as SUPERHUMAN FOCUS, Guardians) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 30 | BEARERS OF HIS LIGHT | Emissaries Imperatus; unit_selected_to_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 31 | SLAYERS OF NIGHTMARES | Emissaries Imperatus; unit_selected_to_fight; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 32 | SELFLESS SERVICE | Emissaries Imperatus; charge_phase_end; 1 CP | ✅ ported | G 36/68 samples (eligible 50, apply 106, ai 110); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; follow-up Heroic-Intervention charge move (board's generic HI / charge drag, not e2e'd for this card) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 33 | RAPID REACTIONS | Aquilan Shield; enemy_ended_move; 1 CP | ✅ ported | G 18/68 samples (eligible 34, apply 34, ai 34); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; follow-up shooting auto-resolved by the engine | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 34 | MANOEUVRE AND FIRE | Aquilan Shield; unit_selected_to_move; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 35 | TIP OF THE TALON | Aquilan Shield; unit_selected_to_shoot; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 36 | ADVANCED STABILISERS | Grav-Assault Force; unit_selected_to_shoot; 1 CP | ✅ ported | G 39/68 samples (eligible 565, apply 250, ai 565); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 37 | VICTORY BEFORE DEATH | Grav-Assault Force; unit_destroyed; 1 CP | ✅ ported | G 24/68 samples (eligible 222, apply 168, ai 222); S 2 | unit_destroyed window; objective secondary: buttons + objective-marker tap (U3 fixed, Z2 699e0e51) | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 38 | INEVITABLE ANNIHILATION | Grav-Assault Force; unit_selected_to_shoot; 1 CP | ✅ ported | G 39/68 samples (eligible 565, apply 250, ai 565); S 2 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 39 | GOLDEN LIGHT OF THE MOIRAIDES | Dread Host; unit_selected_to_ingress; 2 CP | ✅ ported | G 68/68 samples (eligible 1110, apply 376, ai 1110); T custodes-codex-movement-godot-ports; S 3 | board OK: a direct PLACE_REINFORCEMENT is held behind the window (engine fallback, new TS test); ui-kit routes CUS11E_SELECT_INGRESS_UNIT | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 40 | PRETERNATURAL RAPIDITY | Dread Host; unit_ended_advance_move; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 3 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesCodex11e ai_kind / ai_score (engine port, Godot ai goldens) via @w40k/ai CODEX_STRAT_AI |
| 41 | LIGHTNING WRATH | Dread Host; unit_selected_to_pile_in; 1 CP | ✅ ported | G 68/68 samples (eligible 900, apply 370, ai 900); S 2 | U1 fixed (Z2 290e43b2): the board routes CUS11E_SELECT_PILE_IN_UNIT (routeStepUnit) — window prompt; e2e by Z2 | yes: routes CUS11E_SELECT_* (ai fight.ts, _cus11e_ai_step_select) + ai_score |

### Martial Ka'tah stances (6)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | CONSERVAI | army rule | ✅ ported | F 417; T codex-framework, custodes-family-goldens; S 1; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; ui-kit test (z3c) | yes: CustodesKatah.ai_pick (KATAH_AI) |
| 2 | CALISTUS | army rule | ✅ ported | F 226; S 1; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesKatah.ai_pick (KATAH_AI) |
| 3 | SALVUS | army rule | ✅ ported | F 512; T custodes-family-goldens; S 1; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesKatah.ai_pick (KATAH_AI) |
| 4 | DACATARAI | army rule | ✅ ported | F 349; T codex-framework, custodes-family-goldens; S 1; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; tap e2e (Z4 patch A, e5d29d34) desktop + phone | yes: CustodesKatah.ai_pick (KATAH_AI) |
| 5 | KAPTARIS | army rule | ✅ ported | F 464; T custodes-family-goldens; S 5; R 17 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog; tap e2e (Z4 patch A, e5d29d34) desktop + phone | yes: CustodesKatah.ai_pick (KATAH_AI) |
| 6 | RENDAX | army rule | ✅ ported | F 942; T codex-framework, custodes-family-goldens; S 2; R 16 | window card: board prompt (tap / buttons) + ui-kit StratagemDialog | yes: CustodesKatah.ai_pick (KATAH_AI) |

### Other army rules (5)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | Master of Ka'tahs | army rule | ✅ ported | F 43; T custodes-army-rules; S 15 | variant of a ka'tah card — variant buttons | yes: ai_pick variant |
| 2 | Aegis of the Emperor (FNP) | army rule | ✅ ported | F 42; T damage-allocation-goldens; S 5; R 4 | passive — n.a. | n.a. |
| 3 | Daughters of the Abyss / Psychic Null (FNP) | army rule | ✅ ported | F 22; T custodes-army-rules, damage-allocation-goldens; S 4; R 4 | passive — n.a. | n.a. |
| 4 | Aquila Commander | army rule | ✅ ported | F 11; T custodes-army-rules; S 5 | passive — n.a. | n.a. |
| 5 | Anathema Psykana WARLORD rule | army rule | ✅ ported | T codex-framework, custodes-army-rules, sw11e-abilities; S 4 | Formations: the warlord choice is refused with the reason (generic Formations prompt) | n.a. |

### Datasheet / wargear abilities (36)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | Captain-General |  | ✅ ported | F 6130; P 8; T custodes-abilities-enhancements, modifier-stack-provenance; S 5 | passive (engine hooks) — n.a. | n.a. (passive) |
| 2 | Moment Shackle |  | ✅ ported | F 3007; T custodes-abilities-enhancements, custodes-command-entry-oracle; S 52 | card with variants (attacks / invuln) — buttons | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 3 | SUPREME COMMANDER |  | ✅ ported | F 1468; T setup-available-actions, sm11e-abilities-a; S 6 | passive (engine hooks) — n.a. | n.a. (passive) |
| 4 | Vengeful Surge |  | ✅ ported | F 1468; S 3 | card; surge move auto-resolved | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 5 | Praesidium Shield |  | ✅ ported | F 2428; T codex-framework, custodes-abilities-enhancements; S 10; R 13 | passive (engine hooks) — n.a. | n.a. (passive) |
| 6 | Archeotech Teleport-shunter |  | ✅ ported | F 731; S 3 | phase_start card (forced ingress next) — window prompt | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 7 | Sweeping Advance |  | ✅ ported | F 1464; T ai:fight-unit, custodes-abilities-enhancements, custodes-transition-touchable; S 4 | U2 fixed (Z2 b8fe9da5): a dragged draft with Confirm / Reset / Decline; ui-kit sweepingAdvanceRequest | yes: ai fight.ts _compute_sweeping_advance_action |
| 8 | Living Fortress |  | ✅ ported | F 5850; T custodes-abilities-enhancements; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 9 | Vexilla |  | ✅ ported | F 1684; T custodes-abilities-enhancements; S 4; R 13 | passive (engine hooks) — n.a. | n.a. (passive) |
| 10 | Slayer of Tyrants |  | ✅ ported | F 2002; T custodes-abilities-enhancements; S 1; R 4 | passive (engine hooks) — n.a. | n.a. (passive) |
| 11 | Quicksilver Execution |  | ✅ ported | F 1508; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 12 | Unyielding Ancient |  | ✅ ported | F 2930; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 13 | Destructor Optics |  | ✅ ported | F 4090; S 3 | passive (engine hooks) — n.a. | n.a. (passive) |
| 14 | Repulsor Suspensor Technology |  | ✅ ported | F 1462; S 3 | card + reactive normal move (board panel) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 15 | Assault Vehicle |  | ✅ ported | F 1462; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 16 | Guardian Eternal |  | ✅ ported | F 4060; T custodes-abilities-enhancements; S 2 | passive (engine hooks) — n.a. | n.a. (passive) |
| 17 | Mobile Hunter |  | ✅ ported | F 1768; T custodes-abilities-enhancements, custodes-family-goldens; S 3 | unit_has_shot card + reactive move: board panel (Z2 e2e cus11e_c7_shoot) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 18 | Assault Dropship |  | ✅ ported | F 1460; T custodes-abilities-enhancements; S 2 | passive (engine hooks) — n.a. | n.a. (passive) |
| 19 | Infernus Firebombs |  | ✅ ported | F 1663; T custodes-family-goldens; S 3 | card + unit secondary (board tap) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 20 | Swift Onslaught |  | ✅ ported | F 5120; T custodes-abilities-enhancements; S 8; R 17 | passive (engine hooks) — n.a. | n.a. (passive) |
| 21 | Sword of the Throne |  | ✅ ported | F 1468; T custodes-abilities-enhancements, custodes-window-oracle; S 3; R 4 | phase_start card + mark (unit secondary): board tap e2e (Z4 patch B, a694394c) + game-app e2e prompt click, desktop + phone | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 22 | Seeker's Instincts |  | ✅ ported | F 730; T custodes-abilities-enhancements; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 23 | Corner the Quarry |  | ✅ ported | F 1460; T custodes-abilities-enhancements; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 24 | Impenetrable Defence |  | ✅ ported | F 5730; T custodes-abilities-enhancements; S 1; R 4 | passive (engine hooks) — n.a. | n.a. (passive) |
| 25 | Purity of Execution |  | ✅ ported | F 1807; T custodes-abilities-enhancements, custodes-detection-bonus, custodes-family-goldens; S 3; R 17 | card + unit secondary (board tap) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 26 | Take Wing |  | ✅ ported | F 1593; T custodes-family-goldens; S 4 | card — window prompt | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 27 | Neutronium Cascade Mine |  | ✅ ported | F 1464; T custodes-abilities-enhancements; S 6 | card + unit secondary (board tap) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 28 | Swift Ruin |  | ✅ ported | F 1462; T custodes-abilities-enhancements; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 29 | Dread Foe |  | ✅ ported | F 4060; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 30 | Stand Vigil |  | ✅ ported | F 8068; T abilities-godot-ports, custodes-abilities-enhancements; S 8; R 13 | passive (engine hooks) — n.a. | n.a. (passive) |
| 31 | Sanctified Flames |  | ✅ ported | F 2289; T custodes-family-goldens; S 5 | card + unit secondary (board tap) | yes: CustodesAbilities.ai_score (ABILITY_SCORERS) |
| 32 | Death Blow |  | ✅ ported | F 1508; T sm11e-detachments-b; S 4 | passive (engine hooks) — n.a. | n.a. (passive) |
| 33 | Deft Parry |  | ✅ ported | F 4824; S 3 | passive (engine hooks) — n.a. | n.a. (passive) |
| 34 | Reap a Terrible Tally |  | ✅ ported | F 11228; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 35 | Advanced Firepower |  | ✅ ported | F 1460; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |
| 36 | Strike from the Skies |  | ✅ ported | F 1570; S 1 | passive (engine hooks) — n.a. | n.a. (passive) |

### Enhancements (29)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | Bane of Abominations | guardians of the throne | ✅ ported | F 103; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 2 | Emperor's Light | guardians of the throne | ✅ ported | F 59; S 1 | passive / list build — n.a. | n.a. |
| 3 | Castellan's Mark | guardians of the throne | ✅ ported | F 51; S 5 | passive / list build — n.a. | n.a. |
| 4 | Eagle's Eye | guardians of the throne | ✅ ported | F 477; T custodes-abilities-enhancements; S 3 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |
| 5 | Not a Shell Wasted | aquilan shield | ✅ ported | F 57; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 6 | Pareldor's Caducatrix | aquilan shield | ✅ ported | F 77; T custodes-abilities-enhancements; S 2 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |
| 7 | Flawless Bladework | dread host | ✅ ported | F 343; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 8 | Auric Exemplar | dread host | ✅ ported | F 251; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 9 | From the Hall of Armouries | emperor's chosen | ✅ ported | F 319; T custodes-abilities-enhancements; S 3 | passive / list build — n.a. | n.a. |
| 10 | Radiant Mantle | emperor's chosen | ✅ ported | F 233; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 11 | Edge of the Blade | emissaries imperatus | ✅ ported | F 57; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 12 | Auriferous Orb | emissaries imperatus | ✅ ported | F 41; T custodes-abilities-enhancements; S 2 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |
| 13 | Unstoppable Destroyer | shadowkeepers | ✅ ported | F 43; T custodes-abilities-enhancements; S 2 | passive / list build — n.a. | n.a. |
| 14 | Genalchemic Warding | shadowkeepers | ✅ ported | F 57; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 15 | Sally Forth | solar watch | ✅ ported | F 55; T custodes-abilities-enhancements; S 3 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |
| 16 | Auric Eagle | solar watch | ✅ ported | F 35; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 17 | Arae-Shrike | honoured companions | ✅ ported | F 29; S 1 | passive / list build — n.a. | yes: A1 fixed (AI3 b79c578ba, Z4 patch): reserves placement + Rapid Ingress both use custodesKeyInGroup |
| 18 | Celeritous Sentries | honoured companions | ✅ ported | F 65; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 19 | Shroud of the Hidden Blade | auric champions | ✅ ported | F 43; S 1 | passive / list build — n.a. | n.a. |
| 20 | Superior Creation | auric champions | ✅ ported | F 43; T custodes-abilities-enhancements; S 7 | passive / list build — n.a. | n.a. |
| 21 | Inspirational Exemplar | auric champions | ✅ ported | F 253; T custodes-abilities-enhancements; S 2 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |
| 22 | Lightning Descent | lions of the emperor | ✅ ported | F 55; T custodes-abilities-enhancements; S 2 | passive / list build — n.a. | n.a. |
| 23 | Leonine Ferocity | lions of the emperor | ✅ ported | F 57; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 24 | Memento Moritoi | might of the moritoi | ✅ ported | F 85; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 25 | Augury Uplink | might of the moritoi | ✅ ported | F 41; S 1 | passive / list build — n.a. | n.a. |
| 26 | Anti-gravitic Mobility | grav-assault force | ✅ ported | F 41; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 27 | Combat Deployment | grav-assault force | ✅ ported | F 61; T custodes-abilities-enhancements; S 1 | passive / list build — n.a. | n.a. |
| 28 | Oblivion Knight | null maiden vigil | ✅ ported | F 315; T custodes-abilities-enhancements; S 2 | passive / list build — n.a. | n.a. |
| 29 | Huntress' Eye | null maiden vigil | ✅ ported | F 59; S 2 | free choice offer in a window (cus11e_rule_enh_*) — window prompt | yes: CustodesDetachments.ai_decide -> CustodesEnhancements.ai_decide (RULE_AI) |

### Detachment rules (13)

| # | Item | Detachment / when | Engine | Evidence | Board / UI | AI |
|---|---|---|---|---|---|---|
| 1 | Martial Mastery | guardians of the throne | ✅ ported | F 798; T custodes-army-rules; S 2 | free choice offer (Martial Mastery) in a window — window prompt | yes: CustodesDetachments.ai_decide (RULE_AI) |
| 2 | Gilded Guardians | aquilan shield | ✅ ported | F 857; T custodes-army-rules; S 2 | passive — n.a. | n.a. |
| 3 | Instruments of the Emperor's Wrath | dread host | ✅ ported | F 576; S 2 | passive — n.a. | n.a. |
| 4 | Magna Imperator | emperor's chosen | ✅ ported | F 4; T custodes-army-rules; S 2 | passive — n.a. | n.a. |
| 5 | Heralds of the Throne | emissaries imperatus | ✅ ported | F 15; S 2 | passive — n.a. | n.a. |
| 6 | Wardens of the Dark Cells | shadowkeepers | ✅ ported | F 749; T custodes-army-rules; S 2 | free choice offer (Dreadful Foe) in a window — window prompt | yes: CustodesDetachments.ai_decide (RULE_AI) |
| 7 | Talon Sortie | solar watch | ✅ ported | F 14; T custodes-army-rules; S 5 | passive — n.a. | n.a. |
| 8 | Companion's Watch | honoured companions | ✅ ported | F 24; T custodes-army-rules; S 3 | passive — n.a. | n.a. |
| 9 | Assemblage of Might | auric champions | ✅ ported | F 109; S 2 | passive — n.a. | n.a. |
| 10 | On Gilded Wings | lions of the emperor | ✅ ported | F 135; T custodes-army-rules; S 4; R 17 | free choice offer (On Gilded Wings) in a window — window prompt | yes: CustodesDetachments.ai_decide (RULE_AI) |
| 11 | Moritoi Ancients | might of the moritoi | ✅ ported | S 2 | passive — n.a. | n.a. |
| 12 | Flare Shields | grav-assault force | ✅ ported | T custodes-army-rules; S 2 | passive — n.a. | n.a. |
| 13 | Silent Sisterhood | null maiden vigil | ✅ ported | T custodes-army-rules; S 2 | passive — n.a. | n.a. |

## Gaps

### E2 — engine: ability cards ignored offers_suppressed (fixed, dc804d7e7)
CustodesAbilities.window_offers returns no card when offers_suppressed (ScenarioRunner's custodes_abilities
policy, CustodesAbilities.gd:865-869); the port ignored ctx.settings.offersSuppressed, so Y2's run-all failed
sp/cus11e_psy_chaff_volley (Purity of Execution) and sp/attached_char_untargetable_11e (Moment Shackle at
Shooting entry). Fixed in abilities.ts windowOffers (every card path goes through it) — the same gate as Z3's 340d47541 (byte-identical hunk); test
custodes-abilities-offers-suppressed (+ the two scenarios pass on Y2's head).

### Game app (vs AI) — found by apps/game/e2e/custodes.ts (2026-12-23)
- Board (Z2, patch board-vsai-game-fixes-on-z2-f6e8e300): a web new game loaded no faction stratagems
  (load_faction_stratagems_for_player never ported) — no Custodes stratagem was offered at all; both seats
  were HUMAN in game_config (Scoring held the AI's card action); kit-mode prompt answers to room decisions
  were refused; the last deployment preview threw (no seed).
- AI4: the Ghazghkull warlord loop (12155e4df) and the roll-off deadlock (34d580ff1; Y1 4942bba66 app-side).

### E1 — engine: the phase_end window (3 rows) — FIXED on cp6 (re-checked 2026-12-23)
SUPERHUMAN FOCUS (Guardians of the Throne, Emperor's Chosen) and IMPENETRABLE BASTION ride `phase_end`, which Godot opens in
PhaseManager._on_phase_completed (PhaseManager.gd:440-452) for both players. The cards themselves are ported and golden-tested
(validate / offers / apply / ai), but no TS phase opened the window on cp5. **Already fixed by Z3** on claude/w40k-z3c-codex-prompts
7713b3ca3 (BasePhase.cus11e_open_phase_end_window; oracle: g68's 30 recorded phase_end decisions), which is on Z2's head c791c68f
and reaches epic-bell with the next checkpoint. Not re-done here (BasePhase is not a Custodes file; no duplicate).
It escaped the Custodes window oracle because no recorded game in this tree has those detachments (g68 is on z3c).

### U1 — board: pile-in / consolidation selection route (2 rows) → Z2
Godot's FightController routes a pile-in / consolidation selection through CUS11E_SELECT_PILE_IN_UNIT /
CUS11E_SELECT_CONSOLIDATION_UNIT (FightController.gd:2798, :2974, `_cus11e_route_step_unit`) when the player has a stratagem for
unit_selected_to_pile_in / unit_selected_to_consolidate; the engine (like FightPhase.gd) opens those windows only on that action, it is
not in get_available_actions, and a direct PILE_IN / CONSOLIDATE never asks. ui-kit has the route (`custodesStepRoute`, z3c,
tested on g28 with a Dread Host edit); Z2's board sends PILE_IN / CONSOLIDATE directly, so LIGHTNING WRATH and EMPEROR'S DOMAIN
cannot be used from the board. (Space Marines' TACTICAL FOCUS rides the same consolidation window: same fix.) Ingress is not
affected: MovementPhase holds a direct PLACE_REINFORCEMENT behind unit_selected_to_ingress (new test below).

### U2 — board: Sweeping Advance has no move (1 row) → Z2
The Fight phase offers SWEEPING_ADVANCE {unit_id, in_engagement, move_distance}; Godot's SweepingAdvanceDialog lets the player
drag the models (`movements`). The board passes the action through `asDispatchable` as a plain button, i.e. with no
`movements`: the once-per-battle use is spent and nothing moves. ui-kit's `sweepingAdvanceRequest` (z3c) describes it as a
'board' move prompt.

### U3 — minor: objective secondaries are buttons only
IMPENETRABLE BASTION and VICTORY BEFORE DEATH pick an objective; the board lists one button per objective (windowRequest),
but a tap on the objective marker does not answer (unit taps do). Convenience, not a blocker.

### A1 — AI: Arae-Shrike in the AI's reserves placement (1 row) → AI owner
AIDecisionMaker._get_omni_scrambler_positions_from_snapshot (:8325-8331) treats an enemy unit whose group carries Arae-Shrike
like Omni-scramblers (no ingress set-up within 12"). @w40k/ai has two ports of that scan: reactive/evaluators.ts (Rapid
Ingress) ports it (custodesKeyInGroup), but phases/reserves.ts (the AI's reinforcement placement, :319 / :607) still has the
stub that throws NotPortedError when an enemy group carries the enhancement — so an AI arriving from reserves against an
Honoured Companions army with Arae-Shrike stops the game. The SIM runs did not hit it (no Arae-Shrike in those lists).
Patch: .llm/patches/ai-reserves-arae-shrike-on-cp5-64782ee6.patch (reserves.ts uses custodesKeyInGroup, as evaluators.ts does;
+ test/reserves-arae-shrike.test.ts: the two scans agree, the bearer's models deny, its own player is not denied; fails with
NotPortedError before the patch). With it: ai 348/0, tsc + eslint clean.

Every other Custodes AI decision is ported and delegates to the engine's ported heuristics (CODEX_STRAT_AI / ABILITY_SCORERS /
KATAH_AI / RULE_AI, the S-panel `scoreFactionStratagemUse`, the pile-in / consolidation routes, Sweeping Advance); the other
NotPortedError sites in @w40k/ai are fallbacks behind those ported maps.

## Tests added by this audit
- `engine/test/custodes-codex-movement-godot-ports.test.ts`: test_custodes_codex_movement.gd `_section_golden_light` through the
  live Movement phase — CUS11E_SELECT_INGRESS_UNIT opens the window, USE −2 CP, the placement is not asked again, −1 to hit,
  no Fire Overwatch / snap shooting at it (with the Gretchin control), expiry at the owner's next turn, and the held
  PLACE_REINFORCEMENT fallback (declining places it).

## Godot test files with no TS port (evidence follow-ups, no known gap)
- test_custodes_codex_movement.gd / _other.gd / _shooting.gd: their registry / per-card sections are what the stratagem goldens
  export; the live-flow sections: golden_light (ported above), superhuman_focus (Z3's g68 tests on z3c), vbd (unit_destroyed
  window in Shooting — generic window tests only), unleash (ui-kit z3c g28 test), selfless / no_escape / rapid_reactions
  (phase follow-up goldens). Next: port `_section_vbd`.
- test_custodes_lions_silent_hunters.gd: 10e Lions / Silent Hunters data rows (superseded by the 11e codex rows).
- test_t014_custodes_invuln.gd: datasheet invulnerable save loading (army data path, covered by the army-data goldens).
