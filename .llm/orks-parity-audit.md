# Codex: Orks (11e) parity audit — Godot vs the web port

Session Z1, 2026-12-22. Scope: every 11e Ork army rule, detachment rule,
enhancement, stratagem and datasheet ability present in Godot's
`scripts/codex/orks/*.gd` and `scripts/stratagems/ork_codex/*.gd` (the codex
rows: `OrkAbilities11e.NAMES` 97, `OrkEnhancements11e.NAMES` 38, the five
stratagem groups' `IDS` 40, `OrkDetachments11e.RULE_NAMES` 15, the
`OrkArmyRules11e` rules). Same columns as Z4's Custodes audit: (a) engine status,
(b) test evidence, (c) board / UI affordance, (d) AI use.

## Summary

| | rows | engine ported | engine gap | n/a (Godot has no behaviour) | web test / Godot golden | no web evidence |
|---|---|---|---|---|---|---|
| Army rules (Waaagh!, War Cry, Da Boss, Unstable Energies) | 4 | 4 | 0 | 0 | 4 | 0 |
| Detachment rules | 15 | 15 | 0 | 0 | 15 | 0 |
| Enhancements | 38 | 38 | 0 | 0 | 38 | 0 |
| Stratagems (bodies: Z2) | 40 | 40 | 0 | 0 | 40 | 0 |
| Datasheet abilities | 97 | 91 | 1 | 5 | 84 | 7 (ported, untested) |

**Gap counts** — engine 1 · test evidence 7 · UI 5 rows missing (3 features) + 6 rows unverified (2 features) · AI 2 rows (1 feature).

1. **Engine (1)** — Taktikal Know-wotz (Kommandos 5 + 5 split): Godot's
   DeploymentController calls `GameState.split_unit_at_deployment` straight
   from the UI (no action, so nothing a replay or the relay can carry). The
   port reads the post-split flag (`ork11e_ab_tk_split`) but has no split
   path. Needs a setup / Formations action like SW's `SW11E_SPLIT_UNIT`:
   **coordinator call** (setup is not Z1's area; the same gap covers 10e
   Combat Squads).
2. **Tests (7)** — ported, no web test and no Godot golden: Paired Krumpas (no
   roster unit carries it — the Nobz have the Kustom Krumpa but not the
   ability), Mobbed (dice-rolling `on_charge_move_ended`), Turbo Engine /
   Pulse Jet (Full Throttle variants; Full Throttle itself is tested and
   played in 3 corpus games), Speednob Support (the golden asks it but no
   layout makes it true), Waaagh! Energy / Wurrboy (psyker level, read by
   the army-rules port's `PSYKER_LEVEL_ABILITIES`). Godot has no GUT test
   for any of them either.
3. **UI** (5 rows / 3 features missing; 6 rows / 2 features unverified), routed to Z2:
   - Shooting-phase Ork reactive move panel (`Ork11eReactiveMovePanel`:
     `ORK11E_REACTIVE_MOVE_STAGE/AUTO/RESET/CONFIRM/REROLL`) — GRAB IT!
     (normal move), GOADED INTO ACTION (surge move). The engine pauses and
     emits `ork11e_reactive_move_started`; neither board nor ui-kit
     handles those actions.
   - Assault-disembark placement (Gut Hatch, READIED BRAWLERS): Y5 is
     adding the DisembarkDialog prompt (in progress, not landed).
   - Taktikal Know-wotz split prompt (DeploymentController): needs the
     engine action first.
   - Unverified: Movement-phase reactive normal moves started by the engine
     (`reactive_source: 'ork11e'` active move: SUPREME KUNNIN', Morgog's
     Finkin' Cap, WHILE THEIR BACKS ARE TURNED, SCARPER!, WHIRLIGIG
     EVASION) — Godot drives them through MovementController's normal move
     UI; whether the board lets the player drag a unit whose move the engine
     began is not proven by any web e2e.
   - Unverified: the free Waaagh! advance re-roll goes through the
     CommandRerollDialog prompt; whether it reads as free (Godot's dialog
     names the source, no CP) is not covered by a web test.
4. **AI** (2 rows / 1 feature), routed to AI4: `installAi` (ai/src/driver/install.ts) does
   not register `ctx.services.AIDecisionMaker`, so an AI-owned assault
   disembark (Gut Hatch / READIED BRAWLERS) throws
   `UnportedRuleError('4 AI (session AI4)')` outside tests that inject
   `computeDisembarkPositions` (Y3 measured g72 MOVEMENT#5 exact 89/89 with
   it injected).

Engine gaps fixed in this audit: none were missing in Z1's files; the
evidence gap was. New Godot golden
`test/fixtures/godot-ork-passive-goldens.json.gz`
(`tools/parity/export_ork_passive_goldens.gd`) + `test/ork-passive-goldens.test.ts`:
Godot's own OrkAbilities11e answers for the three codex rosters (55
datasheets) in 7 board variants — 13671 `attack_mods(actor, weapon,
target)` calls and every per-unit passive hook — equal in the port. It took
the "no web evidence" abilities from 47 to 7 (50 slugs exercised with a
non-default answer, all asserted).

## Update 2026-12-23 (after the coordinator's decisions)

| gap | status | SHA |
|---|---|---|
| Engine: Taktikal Know-wotz split | **closed** — engine action `ORK11E_SPLIT_UNIT` (Deployment phase; `codex/orks/split.ts`, registered in `phases/setup/deployment.ts`), Godot golden `godot-ork-split-goldens.json.gz` (`tools/parity/export_ork_split_goldens.gd`: split, no `flags` key, id collision, dead model, deployed, no ability, re-split) — every unit after equals Godot's, key order included (`test/ork-split-unit.test.ts`). Not in get_available_actions (Godot's DeploymentPhase has none); prompt: Z2 (`splitCandidates`). Godot itself splits outside the action pipeline (UI → GameState), so a Godot replay never carries it. | 5cbcf05db |
| Tests: the 7 ported-but-untested rows | **closed** — Godot pokes `godot-ork-ability-pokes.json.gz` (`tools/parity/export_ork_ability_pokes.gd`, Z5's pattern): Paired Krumpas (attack_mods on/off), Speednob Support (lone operative far/near), Turbo Engine / Pulse Jet (Full Throttle offer, use per variant, Pulse after Turbo), Mobbed (10 / 13 models, seeds 1-4), Waaagh! Energy / Wurrboy (psyker levels, budget before/after a use): 59 calls equal (`test/ork-ability-pokes.test.ts`). | see report |
| AI: AIDecisionMaker service | **closed** on AI4's head (72236967d, `installAi` injects `computeDisembarkPositions`): AI4's oracle test passes, and the four READIED BRAWLERS AI cases run end to end through the engine follow-up with installAi's service (no golden injection) equal to Godot's diffs (scratch test on a merge of Z1 + AI4). Gut Hatch takes the same `assault_disembark` follow-up. | — |
| Perf: read-after-write sites | on C1's core `appliedView` (one mechanism) | 2751fa5b8 |

Remaining: the UI items routed to Z2 (Shooting-phase reactive move panel, assault-disembark placement — Y5, the split prompt; unverified: engine-started Movement reactive moves, the free Waaagh! re-roll label).

### 10e-only rows — not reachable in Godot 11e, out by decision

Kept as `UnportedRuleError('10e')` (user decision: 11e only; coordinator 2026-12-23):

| row | action | why Godot 11e cannot reach it |
|---|---|---|
| Lissen 'Ere Taktiks | `ISSUE_TAKTIK` | FactionAbilityManager.get_taktik_issuers / can_issue_taktik answer nothing at GameConstants.edition >= 11 ("a 10th-edition Taktikal Brigade rule") |
| Da Kaptin | `USE_DA_KAPTIN` | needs the 10e detachment "Freebooter Krew" (not in data/40kdc) |
| Here Be Loot | `SELECT_LOOT_OBJECTIVE` | needs "Freebooter Krew" |
| Krump and Run | `USE_/DECLINE_KRUMP_AND_RUN` | 10e flow; no 11e data row or ability |
| Scatter! | `USE_/DECLINE_SCATTER` | 10e flow; no 11e data row or ability |

Throat Slittas (ShootingPhase P1-12) is reachable only with the 10e Kommandos ability named "Throat Slittas"
(no 11e datasheet has it); it is ported, Godot-golden tested, and has the fixture
`tests/saves/ork11e_throat_slittas_pretrigger.w40ksave`. AERIAL MANOOVER fixture:
`tests/saves/ork11e_aerial_manoover_pretrigger.w40ksave` (the existing Ork saves carry the 10e
"Aerial Manoeuvres" name, so they never offered it).

## Method

- **Engine**: the slug (`'slug'`, `ork11e_ab_<slug>`, csv id) referenced in
  `web/packages/engine/src` outside the names tables, plus any
  `unported(` / `NotPortedError` line naming it (none do). Function-level
  check: every `static func` of `OrkDetachments11e`, `OrkArmyRules11e`,
  `OrkEnhancements11e` has a port (the 5 enhancement list-build helpers live
  in `data/army/listbuild/ork-enhancements.ts`); `ork-hook-coverage.test.ts`
  asserts every Godot hook implementation is registered, in Godot's order.
- **Tests**: engine test files naming the rule (slug, id or display name) and
  Godot goldens naming the slug/id (`ork-passive-goldens` counted only for
  the 50 slugs whose answer it actually exercises). "Replay corpus" = the
  committed replay bundles (replay, replay-extra, replay-astartes,
  replay-legacy-2.0) carrying a unit with the ability, and how many record
  a USE of its offer; the corpus's only Ork army is a Kult of Speed list
  (Deffkilla Wartrike, Deffkoptas, Gretchin, Mek, Stompa, Stormboyz,
  Warbikers, Wazdakka; 13 games), so most rows show 0.
  Godot columns: GUT = `40k/tests/test_ork_*.gd` names it; scen = windowed
  scenarios `40k/tests/scenarios/sp/ork11e_*`.
- **UI**: window offers (`ork11e_ab_*`, `ork11e_rule_*`, `faction_ork_*`,
  codex stratagems) render as ui-kit StratagemDialog cards; their secondary
  picks via `ui-kit/src/codex/orks.ts` `secondaryOptions` (epic-bell head,
  Y5d). Godot controller code that exists for an Ork row (MovementController
  / ShootingController / DeploymentController / DisembarkDialog /
  CommandController) was matched against board / ui-kit / game app
  (`origin/claude/epic-bell-3vao45` edc9e473b).
- **AI**: window offers are scored by the engine's `ai_score` ports through
  `ai/src/reactive/codex-ai.ts` (abilities, enhancements, OrkCodex11e
  stratagems) and `ai/src/reactive/codex/orks.ts` (rule offers:
  `OrkDetachments11e.ai_decide`, Hop Splat, Roar of Mork, Visions); the
  Godot AIDecisionMaker Ork code outside windows is ported: CALL_WAAAGH /
  PLANT_WAAAGH_BANNER timing (`ai/src/phases/command.ts`), the Waaagh!
  advance-and-charge gate (`eval/assignment.ts`), Skyborne Loons reserves
  pricing (`phases/formations.ts` via `reserves_points_value`). Passive rows:
  the engine applies them for both seats.

## Army rules (OrkArmyRules11e)

| rule | engine | tests | UI | AI |
|---|---|---|---|---|
| Waaagh! — riled up (5+ InSv, ranged [ASSAULT], advance + charge) | ported (`codex/orks/army-rules.ts`, FactionAbilityManager riled flags) | ork-army-rules-11e (9 GUT ports), ork-passive-goldens (riled variants) | n/a (state) | advance/charge gate ported (eval/assignment.ts) |
| Waaagh! — free advance re-roll | ported (`free_advance_reroll_source`) | ork-army-rules-11e | the movement phase pauses on `_awaiting_reroll_decision` with `free_ability`; ui-kit CommandRerollDialog answers it (whether it labels the re-roll free rather than 1 CP: unverified) | ported param FIX_WAAAGH_ADV_REROLL (Godot default 0 = off) |
| War Cry (once per battle, either Command phase) | ported (`ork11e_rule_war_cry` window + CALL_WAAAGH) | ork-army-rules-11e, ui-kit e2e-codex-orks (OrkWaaaghBox) | OrkWaaaghBox (ui-kit codex/orks.ts) + rule card | ai/phases/command.ts CALL_WAAAGH timing; rule offer via codex/orks.ts |
| Da Boss (+1 CP at round start if Warlord) | ported | ork-army-rules-11e | n/a | n/a |
| Unstable Energies (psyker budget) | ported (`can_use_psychic` / `record_psychic_use`) | ork-army-rules-11e | n/a (offers filtered) | n/a |

## Detachment rules (OrkDetachments11e) — all ported, all in `ork-detachments-11e` (18 GUT ports)

| detachment | rule | extra evidence | UI | AI |
|---|---|---|---|---|
| War Horde | Get Stuck In | Godot scen ork11e_det_war_horde | n/a | n/a |
| Madcap Meks | Unpredictable Genius (Hop Splat window) | ork-shooting-goldens, shooting-gut-ports | Hop Splat card + pick | ai_pick_hop_splat (ai codex/orks.ts) |
| Wurrband | Powers of da Waaagh! (Roar of Mork, Visions of Violence) | Godot scen | rule cards + Roar pick | _ai_roar_pick, _ai_visions_worth_it |
| Runt Swarm | Sneaky Little Gitz (+ Gretchin BATTLELINE) | | n/a | n/a |
| Wreckas | Wreckin' and Lootin' | ork-stratagem-goldens | n/a | n/a |
| Brute Bosses | 'Ard as Nails | codex-helper-memo | n/a | n/a |
| Bully Boyz | Displays of Savagery | | n/a | n/a |
| Da Big Hunt | Da Hunt is On | | n/a | n/a |
| Dread Mob | Try Dat Button! | ork-after-unit-shot-lazy | rule card (variants) | ai_decide |
| Shoota Boyz | Dakka! Dakka! Dakka! | | n/a | n/a |
| Flyboyz | Skyborne Loons (reserves points) | codex-framework | Formations reserves total | formations.ts reserves_points_value |
| Kult of Speed | Adrenaline Junkies (+ Warbikers BATTLELINE) | 13 corpus games (replays exact) | n/a | n/a |
| Blitz Brigade | Unstoppable Momentum | readied-brawlers (golden) | n/a | n/a |
| Green Tide | Mob-handed Brutality | codex-json-equal | n/a | n/a |
| Taktikal Brigade | Suspiciously Well Organised (+ Stormboyz BATTLELINE) | | n/a | n/a |

Only Kult of Speed is played in the replay corpus; the other 14 rest on the
GUT ports and the stratagem / shooting goldens.

### Datasheet abilities (OrkAbilities11e) — 97

| # | rule | engine | web tests / Godot goldens | replay corpus | Godot GUT / scenario | UI | AI |
|---|---|---|---|---|---|---|---|
| 1 | Boss' Ammo Runt (`boss_ammo_runt`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_selected_to_shoot) | ai_score (engine port via codex-ai.ts) |
| 2 | Might Is Right (`might_is_right`) | ported | ork-passive-goldens | 0 games | — / 1 scen | n/a (passive) | n/a (engine applies) |
| 3 | Intimidating Motivation (`intimidating_motivation`) | ported | ork-abilities-11e, ork-enhancements-11e | 0 games | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 4 | Krushin' Impetus (`krushin_impetus`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_ended_charge_move) | ai_score (engine port via codex-ai.ts) |
| 5 | Waaagh Energy (`waaagh_energy`) | ported (psyker level via army-rules PSYKER_LEVEL_ABILITIES) | — | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 6 | Fix Dat Armour Up (`fix_dat_armour_up`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (battle_shock_step_start) | ai_score (engine port via codex-ai.ts) |
| 7 | More Dakka (`more_dakka`) | ported | ork-fam-queries, ork-passive-goldens | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 8 | Kustom Force Field (`kustom_force_field`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 9 | Grand Warlords Ladz (`grand_warlords_ladz`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 10 | Makari, Hoist Dat Banner! (`makari`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (movement_phase_start) | ai_score (engine port via codex-ai.ts) |
| 11 | Prophet (`prophet`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 12 | Kunnin' Infiltrator (`kunnin_infiltrator`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (fight_phase_end) | ai_score (engine port via codex-ai.ts) |
| 13 | Deff From The Shadows (`deff_from_the_shadows`) | n/a — Godot: NOT implemented (WP-O6: needs Rapid Ingress at the end of the opponent's Movement phase) | — | 0 games | — / — | n/a | n/a |
| 14 | Kustom Dakka (`kustom_dakka`) | ported | ork-passive-goldens | 0 games | GUT / 1 scen | n/a (passive) | n/a (engine applies) |
| 15 | Clever Know-wotz (`clever_know_wotz`) | ported | ork-abilities-11e, ork-passive-goldens | 3 games | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 16 | Crude Surgery (`crude_surgery`) | ported | ork-abilities-11e, ork-transition-touchable | 0 games | GUT / 1 scen | card (battle_shock_step_start) | ai_score (engine port via codex-ai.ts) |
| 17 | Catch Dat Red Bit (`catch_dat_red_bit`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | n/a (passive) | n/a (engine applies) |
| 18 | Ammo Runts (`ammo_runts`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_selected_to_shoot) | ai_score (engine port via codex-ai.ts) |
| 19 | Tide Of Muscle (`tide_of_muscle`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 20 | Never Too Busy (`never_too_busy`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 21 | Downtrodden (`downtrodden`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 22 | Thievin' Scavengers (`thievin_scavengers`) | ported | ork-abilities-11e | 14 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 23 | Rokkit Barrage (`rokkit_barrage`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_has_shot) | ai_score (engine port via codex-ai.ts) |
| 24 | Bomb Squigs (`bomb_squigs`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 25 | Pulsa Rokkit (`pulsa_rokkit`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_selected_to_shoot) | ai_score (engine port via codex-ai.ts) |
| 26 | Get Out Da Way (`get_out_da_way`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 27 | Paired Krumpas (`paired_krumpas`) | ported | — | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 28 | Arrogant Invulnerability (`arrogant_invulnerability`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 29 | Krumpin Time (`krumpin_time`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 30 | Found 'Em! (`found_em`) | ported | ork-abilities-11e, ork-transition-touchable | 0 games | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 31 | Taktikal Know-wotz (`taktikal_know_wotz`) | **gap**: the split (GameState.split_unit_at_deployment, called by DeploymentController) has no engine action; the post-split flag read (ork11e_ab_tk_split) is ported | ork-abilities-11e | 0 games | GUT / — | **missing**: Godot DeploymentController split dialog; no web prompt | n/a (engine applies) |
| 32 | Nowhere To Hide (`nowhere_to_hide`) | ported | ork-abilities-11e | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 33 | Bomb Squig (`bomb_squig`) | ported | ork-abilities-11e | 0 games | GUT / 2 scen | card (unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 34 | Pilin' Out (`pilin_out`) | n/a — Godot: NOT implemented (WP-O6: reactive disembark in the opponent's Movement phase) | — | 0 games | — / — | n/a | n/a |
| 35 | Rokkit Charge (`rokkit_charge`) | ported | ork-abilities-11e | 3 games, used 3 | GUT / 1 scen | card (unit_selected_to_fight) | ai_score (engine port via codex-ai.ts) |
| 36 | Deff From Above (`deff_from_above`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 37 | Aerial Manoover (`aerial_manoover`) | ported | ork-abilities-11e | 3 games, used 1 | GUT / 1 scen | card (fight_phase_end) | ai_score (engine port via codex-ai.ts) |
| 38 | Strafing Run (`strafing_run`) | ported | ork-passive-goldens | 0 games | — / 1 scen | n/a (passive) | n/a (engine applies) |
| 39 | Burna Bomb (`burna_bomb`) | ported | ork-abilities-11e, ork-transition-touchable, ork-passive-goldens | 0 games | GUT / 1 scen | card (fight_phase_end) | ai_score (engine port via codex-ai.ts) |
| 40 | Boom Bomb (`boom_bomb`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (fight_phase_end) | ai_score (engine port via codex-ai.ts) |
| 41 | Go Fer Da Weak Spot (`go_fer_da_weak_spot`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 42 | Blastajet Force Field (`blastajet_force_field`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 43 | High Speed Carnage (`high_speed_carnage`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 44 | Drive-by Skorchin' (`drive_by_skorchin`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 45 | Madcap Artillery (`madcap_artillery`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / 1 scen | card (unit_has_shot) | ai_score (engine port via codex-ai.ts) |
| 46 | Mobile Fortress (`mobile_fortress`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 47 | Dread Ard (`dread_ard`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 48 | Spiteful Power Trip (`spiteful_power_trip`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 49 | Gut Hatch (`gut_hatch`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card + **assault-disembark placement: Y5 (DisembarkDialog prompt, in progress)** | ai_score; auto-placement needs ctx.services.AIDecisionMaker.computeDisembarkPositions (**AI4: installAi does not register it**) |
| 50 | Big An Shooty (`big_an_shooty`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 51 | Big An Stompy (`big_an_stompy`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 52 | Finderz Keeperz (`finderz_keeperz`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 53 | Idol of Belligerence (`idol_of_belligerence`) | ported | ork-abilities-11e | 3 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 54 | Waaagh Effigy (`waaagh_effigy`) | ported | codex-framework | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 55 | Walking Bastion (`walking_bastion`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 56 | Support Shokka (`support_shokka`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 57 | Get Back in da Race! (`get_back_in_da_race`) | ported | ork-abilities-11e | 3 games, used 3 | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 58 | Fuel Mixa Grot (`fuel_mixa_grot`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 59 | Super Runts (`super_runts`) | ported | codex-framework, ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 60 | Keep Huntin'! (`keep_huntin`) | ported | ork-abilities-11e, ork-enhancements-11e | 0 games | GUT / 1 scen | card (unit_selected_to_move, unit_ended_normal_move) | ai_score (engine port via codex-ai.ts) |
| 61 | Dodge Dis (`dodge_dis`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 62 | Thundering Stampede (`thundering_stampede`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 63 | Boss Of Da Hunt (`boss_of_da_hunt`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 64 | Push Dat Bit Back In (`push_dat_bit_back_in`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (battle_shock_step_start) | ai_score (engine port via codex-ai.ts) |
| 65 | Hardy Bioniks (`hardy_bioniks`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 66 | Runnin Wiv Da Herd (`runnin_wiv_da_herd`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 67 | One Last Kill (`one_last_kill`) | ported | ork-abilities-11e, ork-transition-touchable | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 68 | Da Bigger Dey Iz (`da_bigger_dey_iz`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 69 | Beast Snagga Following (`beast_snagga_following`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 70 | Mobbed (`mobbed`) | ported (on_charge_move_ended battle-shock rolls) | — | 0 games | — / 1 scen | n/a (passive) | n/a (engine applies) |
| 71 | Brutal Impact (`brutal_impact`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 72 | Wurrboy (`wurrboy`) | ported (psyker level + Warpath kill_rig mode) | — | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 73 | Fully Loaded Butchery (`fully_loaded_butchery`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 74 | Tramplasquig Charge (`tramplasquig_charge`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 75 | Raucous Occupants (`raucous_occupants`) | n/a — Godot: names table only, no behaviour | — | 0 games | — / — | n/a | n/a |
| 76 | Fortification (`fortification`) | n/a — Godot: names table only (FORTIFICATION keyword rules are core) | — | 0 games | — / — | n/a | n/a |
| 77 | Ramshackle Cover (`ramshackle_cover`) | n/a — Godot: names table only, no behaviour | — | 0 games | — / — | n/a | n/a |
| 78 | Shokk-boosta (`shokk_boosta`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_selected_to_move) | ai_score (engine port via codex-ai.ts) |
| 79 | Trophy Hunters (`trophy_hunters`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 80 | Full Throttle (`full_throttle`) | ported | ork-abilities-11e | 14 games, used 3 | GUT / 1 scen | card (battle_shock_step_start) | ai_score (engine port via codex-ai.ts) |
| 81 | Turbo Engine (`turbo_engine`) | ported (a Full Throttle variant: Turbo Engine) | — | 0 games | — / — | Full Throttle card variant | n/a (engine applies) |
| 82 | Shokk Attack Engine (`shokk_attack_engine`) | ported | ork-abilities-11e | 3 games | GUT / 1 scen | card (battle_shock_step_start) | ai_score (engine port via codex-ai.ts) |
| 83 | Pulse Jet (`pulse_jet`) | ported (a Full Throttle variant: Pulse Jet) | — | 0 games | — / — | Full Throttle card variant | n/a (engine applies) |
| 84 | Waaagh Banner (`waaagh_banner`) | ported | ork-army-rules-11e, ork-detachments-11e, ork-fam-queries +1 | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 85 | Sumfin To Prove (`sumfin_to_prove`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |
| 86 | Even More Dakka (`even_more_dakka`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 87 | Blitz Dem Gitz (`blitz_dem_gitz`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 88 | That'll Learn Ya (`thatll_learn_ya`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card (unit_battle_shocked) | ai_score (engine port via codex-ai.ts) |
| 89 | Speednob Support (`speednob_support`) | ported | — | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 90 | Bust 'Em (`bust_em`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / 1 scen | card (unit_has_shot) | ai_score (engine port via codex-ai.ts) |
| 91 | Mobile Arsenal (`mobile_arsenal`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 92 | Nazdregs Know Wotz (`nazdregs_know_wotz`) | ported | ork-passive-goldens | 0 games | — / — | n/a (passive) | n/a (engine applies) |
| 93 | Supreme Kunnin' (`supreme_kunnin`) | ported | ork-abilities-11e | 0 games | GUT / 1 scen | card + Movement-phase reactive normal move (MovementController ork11e_source) — **board unverified** | ai_score (engine port via codex-ai.ts) |
| 94 | Squig Barrage (`squig_barrage`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / 1 scen | card (unit_has_shot) | ai_score (engine port via codex-ai.ts) |
| 95 | Da Jump (`da_jump`) | ported | codex-helper-memo, data-army, ork-abilities-11e +1 | 0 games | GUT / 1 scen | card (movement_phase_start, movement_phase_end) | ai_score (engine port via codex-ai.ts) |
| 96 | Warpath (`warpath`) | ported | ork-abilities-11e, ork-army-rules-11e, ork-enhancements-11e | 0 games | GUT / 1 scen | card (unit_selected_to_fight) | ai_score (engine port via codex-ai.ts) |
| 97 | Beastscent (`beastscent`) | ported | ork-abilities-11e, ork-passive-goldens | 0 games | GUT / — | n/a (passive) | n/a (engine applies) |

### Enhancements (OrkEnhancements11e) — 38

| # | rule | engine | web tests / Godot goldens | replay corpus | Godot GUT / scenario | UI | AI |
|---|---|---|---|---|---|---|---|
| 1 | Headwoppa's Killchoppa (`headwoppas_killchoppa`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 2 | Da Boss is Watchin' (`da_boss_is_watchin`) | ported | ork-enhancements-11e | 0 games | GUT / 2 scen | card (movement_phase_start, unit_selected_to_move) | ai_score (engine port via codex-ai.ts) |
| 3 | Kunnin' But Brutal (`kunnin_but_brutal`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 4 | Follow Me Ladz (`follow_me_ladz`) | ported | ork-enhancements-11e | 0 games | GUT / 2 scen | card (list-build / passive) | n/a (engine applies) |
| 5 | Glory Hog (`glory_hog`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 6 | It Came from da Drops (`it_came_from_da_drops`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 7 | Smoky Gubbinz (`smoky_gubbinz`) | ported | ork-enhancements-11e | 14 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 8 | Competitive Streak (`competitive_streak`) | ported | ork-enhancements-11e | 14 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 9 | Cybork Boosta (`cybork_boosta`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 10 | Dreadherder (`dreadherder`) | ported | ork-after-unit-shot-lazy, ork-enhancements-11e | 0 games | GUT / 2 scen | card (unit_selected_to_shoot) | ai_score (engine port via codex-ai.ts) |
| 11 | Ferocious Show-off (`ferocious_show_off`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 12 | 'Ardboyz (`ardboyz`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 13 | Wimp-kickaz (`wimp_kickaz`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 14 | Tellyporta Boss (`tellyporta_boss`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 15 | Kill Kommanda (`kill_kommanda`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 16 | Throat-slittas (`throat_slittas`) | ported | ork-enhancements-11e, golden:ork-shooting-goldens | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 17 | Targetin' Gizmos (`targetin_gizmos`) | ported | ork-enhancements-11e, ork-fam-queries | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 18 | Boss Boomer (`boss_boomer`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 19 | Kaptin's Hat (`kaptins_hat`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 20 | Supa-snazz Dakka (`supa_snazz_dakka`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 21 | Extra Sneaky (`extra_sneaky`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 22 | Minefield Detail (`minefield_detail`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 23 | Supa-glowy Fing (`supa_glowy_fing`) | ported | ork-after-unit-shot-lazy, ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 24 | Targetin' Squigs (`targetin_squigs`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 25 | Mekwaaagh! Mastermind (`mekwaaagh_mastermind`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 26 | Temperamental Shokka (`temperamental_shokka`) | ported | ork-after-unit-shot-lazy, ork-enhancements-11e | 0 games | GUT / 2 scen | card (unit_selected_to_shoot) | ai_score (engine port via codex-ai.ts) |
| 27 | Enhanced Runt-maw (`enhanced_runt_maw`) | ported | ork-after-unit-shot-lazy, ork-enhancements-11e | 0 games | GUT / 1 scen | card (unit_has_shot) | ai_score (engine port via codex-ai.ts) |
| 28 | Surly as a Squiggoth (`surly_as_a_squiggoth`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 29 | Brutal But Kunnin' (`brutal_but_kunnin`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 30 | Blitzboss (`blitzboss`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 31 | Proper Killy (`proper_killy`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 32 | Morgog's Finkin' Cap (`morgogs_finkin_cap`) | ported | ork-enhancements-11e | 0 games | GUT / 2 scen | card + Movement-phase reactive normal move — **board unverified** | ai_score (engine port via codex-ai.ts) |
| 33 | Da Gobshot Thunderbuss (`da_gobshot_thunderbuss`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 34 | Flyboss (`flyboss`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 35 | Impulsive Recon (`impulsive_recon`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 36 | Da Krunch (`da_krunch`) | ported | ork-enhancements-11e | 0 games | GUT / 1 scen | card (list-build / passive) | n/a (engine applies) |
| 37 | 'Eadbanger (`eadbanger`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |
| 38 | Warphead (`warphead`) | ported | ork-enhancements-11e | 0 games | GUT / — | card (list-build / passive) | n/a (engine applies) |

### Stratagems (scripts/stratagems/ork_codex, Z2) — 40

| # | rule | engine | web tests / Godot goldens | replay corpus | Godot GUT / scenario | UI | AI |
|---|---|---|---|---|---|---|---|
| 1 | Hit-em-harder-war-horde (`hit-em-harder-war-horde`) | ported | codex-framework, golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 2 | Mow-em-down-war-horde (`mow-em-down-war-horde`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 3 | Unbridled-carnage-green-tide (`unbridled-carnage-green-tide`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 4 | Armed-to-da-teef-bully-boyz (`armed-to-da-teef-bully-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 5 | Orks-is-never-beaten-war-horde (`orks-is-never-beaten-war-horde`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 6 | Too-arrogant-to-die-bully-boyz (`too-arrogant-to-die-bully-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 7 | Crazed-rampage-dread-mob (`crazed-rampage-dread-mob`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 8 | Keep-it-runnin-blitz-brigade (`keep-it-runnin-blitz-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 9 | Instinctive-hunters-da-big-hunt (`instinctive-hunters-da-big-hunt`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 10 | Close-range-dakka-war-horde (`close-range-dakka-war-horde`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 11 | Vindictive-artillerists-madcap-meks (`vindictive-artillerists-madcap-meks`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 12 | Drive-by-bustin-wreckas (`drive-by-bustin-wreckas`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 13 | Kustom-dakka-shoota-boyz (`kustom-dakka-shoota-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 14 | Glowin-dakka-shoota-boyz (`glowin-dakka-shoota-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 15 | Never-enough-dakka-shoota-boyz (`never-enough-dakka-shoota-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 16 | Long-uncontrolled-bursts-flyboyz (`long-uncontrolled-bursts-flyboyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 17 | Dakkastorm-kult-of-speed (`dakkastorm-kult-of-speed`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 18 | Grab-it-wreckas (`grab-it-wreckas`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + **Shooting-phase reactive move panel (ORK11E_REACTIVE_MOVE_*): missing in board/ui-kit** | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 19 | Grot-shields-runt-swarm (`grot-shields-runt-swarm`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 20 | Hulking-brutes-bully-boyz (`hulking-brutes-bully-boyz`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 21 | Speediest-freeks-kult-of-speed (`speediest-freeks-kult-of-speed`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 22 | Gun-crazy-show-offs-wreckas (`gun-crazy-show-offs-wreckas`) | ported | ork-stratagem-goldens, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 23 | Goaded-into-action-da-big-hunt (`goaded-into-action-da-big-hunt`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + **Shooting-phase surge move panel (ORK11E_REACTIVE_MOVE_*): missing in board/ui-kit** | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 24 | Fungus-fuel-injection-war-horde (`fungus-fuel-injection-war-horde`) | ported | golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 25 | Ere-we-go-green-tide (`ere-we-go-green-tide`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 26 | Stomping-juggernaut-dread-mob (`stomping-juggernaut-dread-mob`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 27 | Mind-mostly-on-the-mission-taktikal-brigade (`mind-mostly-on-the-mission-taktikal-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 28 | Dubious-restraint-taktikal-brigade (`dubious-restraint-taktikal-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 29 | Readied-brawlers-blitz-brigade (`readied-brawlers-blitz-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + **assault-disembark placement: Y5 (in progress)** | ai_score; auto-placement needs ctx.services.AIDecisionMaker (**AI4**) |
| 30 | Scarper-runt-swarm (`scarper-runt-swarm`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + Movement-phase reactive normal move — **board unverified** | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 31 | Whirligig-evasion-flyboyz (`whirligig-evasion-flyboyz`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + Movement-phase reactive normal move — **board unverified** | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 32 | Where-dya-fink-youre-going-da-big-hunt (`where-dya-fink-youre-going-da-big-hunt`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 33 | While-their-backs-are-turned-taktikal-brigade (`while-their-backs-are-turned-taktikal-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | card + Movement-phase reactive normal move — **board unverified** | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 34 | Dread-power-dread-mob (`dread-power-dread-mob`) | ported | ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 35 | Delicious-eating-squigs-kult-of-speed (`delicious-eating-squigs-kult-of-speed`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 36 | Mob-mentality-green-tide (`mob-mentality-green-tide`) | ported | ork-stratagem-goldens, ork-stratagem-gut-ports, golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 37 | Breakin-heads-war-horde (`breakin-heads-war-horde`) | ported | golden:ork-stratagem-goldens, golden:sw-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 38 | Impending-krunch-blitz-brigade (`impending-krunch-blitz-brigade`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 39 | Flyin-headbutt-flyboyz (`flyin-headbutt-flyboyz`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |
| 40 | Infested-war-zone-runt-swarm (`infested-war-zone-runt-swarm`) | ported | golden:ork-stratagem-goldens | — | GUT / — | StratagemDialog card (ui-kit) + secondary pick (codex/orks.ts) | OrkCodex11e ai_kind/ai_score (engine port via codex-ai.ts) |

## Godot rows with no behaviour (copied as-is: nothing to port)

Deff from the Shadows and Pilin' Out are marked NOT implemented in Godot's
own WP-O6 audit (`.llm/codex_11e_wahapedia/ork_abilities_audit.md`);
Raucous Occupants, Fortification and Ramshackle Cover exist only in
`OrkAbilities11e.NAMES`. Krump and Run / Scatter! (10e flows) stay
unported by decision (11e only).

## Reproduce

`node` scripts in the session scratchpad generated the tables
(`inv.mjs` cross-references, `doc.mjs` render); the golden:
`godot --headless --path 40k -s tools/parity/export_ork_passive_goldens.gd -- --out=$PWD/web/packages/engine/test/fixtures/godot-ork-passive-goldens.json`
then `gzip -9 -n -f` it; test: `cd web/packages/engine && node --test test/ork-passive-goldens.test.ts`.
