# Ork scenarios in Y2's run-all — cuts by owner (Z1)

Run on Z1 head + Y2 `c3fa26ab1` with `.llm/patches/z1-ork-scenario-bindings.patch`
applied (`web/packages/game-test/scripts/run-all.ts`).

| | before | after |
|---|---|---|
| Orks complete (of 142) | 15 | 17 (+ ork11e_scarper_after_disembark, ork11e_ab_catch_dat_red_bit) |
| Custodes complete (of 91) | 11 | 13 |
| pass / fail / blocked (all) | 681 / 7 / 0 | 681 / 7 / 0 |
| scenarios that got worse | — | none (played steps compared per scenario) |

## Ork-owned cuts closed (Z1)

- `RulesEngine.ork11e_ab_mods()` (3 scenarios) → `ork11eAbMods` (attack/faction.ts).
- `MovementPhase._ork11e_greedy_disembark_payload()` (1) → `ork11eGreedyDisembarkPayload`
  (phases/movement/assault-disembark.ts), Godot golden in
  `godot-readied-brawlers.json.gz` (`greedy`, 7 payloads equal).
- `load("res://scripts/Ork*.gd")` static reads → `CODEX_LOADS` entries for
  OrkAbilities11e / OrkArmyRules11e / OrkDetachments11e / OrkEnhancements11e /
  OrkCodexMovement. These scenarios now run further and are cut later, at UI steps.

The binding lines are in Y2's files (test/support/scenarios/harness.ts, helpers.ts).
They are delivered as a patch for Y2 to apply, not committed here.

## Remaining cuts — none Ork-owned

| owner | cut | Ork scenarios |
|---|---|---|
| Y2 | `click_unit` | 48 |
| Y2 | `click_node` / `click_if_visible` | 19 |
| Y2 | `execute_script` UI/tree scripts (PhaseManager phase instance, controllers, SceneRefs, AIPlayer, StratagemManager loading, item lists) | 46 |
| Y2 | `StratagemManager.stratagems` (no_stale_boot_stratagems), `RulesEngine.RNGService` (unbridled_carnage) | 2 |
| Y2 | classifier false positive: `OrkAbilities11e.get` is `m.get` on a result dict (enh_temperamental_shokka; counted in click_node above) | — |
| Y4 | `phase._compute_engagement_flags()` (goaded_into_action, grot_shields, hulking_brutes, reactive_core_then_codex, reactive_dont_offer_again, speediest_freeks) | 6 |
| Y4 | AttackAssignmentDialog (det_da_big_hunt, step 26) | 1 |
| covered on web | ork11e_enh_builder_cloud_army: `cd web && npm run test:e2e:orks-game` (web/apps/builder/e2e/e2e-orks-codex-game.mjs) runs the builder half, then in the web game on desktop and iPhone 13: Refresh Cloud Armies, pick, Start, Formations, plus the scenario's checks | 1 |
