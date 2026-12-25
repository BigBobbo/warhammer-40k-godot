# `src/attack/` — the attack pipeline (checklist 2.1 kernels + 2.6)

Statement-for-statement ports at edition 11 (plan §10.1: 10e branches are not ported). Every die
comes from the `DiceRng` passed in, in Godot's draw order. Like Godot, the entry points write the
board they are given in place where Godot does (one-shot marks, Grot Shields mortal wounds, the
swing-back `alive` / `fought_this_phase` toggles, overwatch casualties, loadout stamps) and return
the same writes as diffs.

| Module | Godot source |
|---|---|
| `sequence.ts`, `gather.ts` | `AttackSequence.gd` per-die evaluation, 04.03 gathering (2.1) |
| `env.ts` | the injected context: codex hooks, weapon tables, loadout resolver, session O's targeting deps; `_apply_diff_to_board`, `improve_ap` / `worsen_ap` |
| `faction.ts` | `RulesEngine.gd:9987-10975, 6314-6440` army-rule helpers (ported) and codex wrappers (`ork11e_*`, `cus11e_*`, `sm11e_*`, `_cus11e_codex()`, ... → `ctx.codex` hooks); FactionAbilityManager static queries |
| `ranged.ts` | `resolve_shoot` (:806), `resolve_shoot_until_wounds` (:894), `resolve_shoot_hits` / `_wounds` (:989/:1033), `_resolve_assignment` (:4403, auto) and `_resolve_assignment_hits` / `_wounds` (:2184/:3094, staged) as ONE body with `path: 'auto' \| 'staged'` at the places Godot's two copies differ |
| `save-data.ts` | `prepare_save_resolution` (:15684), `prepare_melee_save_resolution` (:15912), `_get_save_allocation_requirements`, `_check_model_has_cover` / `check_benefit_of_cover` |
| `melee.ts` | `resolve_melee_attacks` (+ swing-back :13444), `_interactive`, `resolve_melee_hits` / `_wounds` / `_saves_auto`, `_resolve_melee_assignment_{hits,wounds,saves}`, MA-LOADOUT swingers |
| `reroll.ts` | `staged_die_already_rerolled`, `reroll_hit_die`, `reroll_wound_die` (:1066-1258) |
| `overwatch.ts` | `snap_shooting_targets_11e`, `build_snap_assignments_11e` (15.09; the shot itself is `resolveShoot` with `overwatch: true`), `resolve_overwatch_shooting` (Godot's fourth copy, :1259/:1697, ported as is) |
| `preview.ts` | `preview_attack` (:17812), `average_dice_notation`, `_preview_*` |
| `pause.ts` | the pause payloads in `state.phase_state.attack.pending` (diff helpers) |

Saves, allocation, FNP, mortal wounds, hazardous and damage are session Q's `src/damage`;
eligibility, LoS, half range and cover geometry are session O's `src/rules/targeting` /
`visibility` and `src/geometry/terrain`.

## Entry points for the phases (2.13 shooting, 2.15 fight, 2.12 movement / 2.14 charge for snap shots)

```ts
const env = createAttackEnv(ctx, state, loadout);          // once per action
resolveShoot(env, action, board, rng)                       // auto ranged (AI / fast roll)
resolveShootUntilWounds(env, action, board, rng)           // interactive / networked ranged -> save_data_list
resolveShootHits -> [rerollHitDie] -> resolveShootWounds -> [rerollWoundDie]   // staged + Command Re-roll
resolveMeleeAttacks / resolveMeleeAttacksInteractive / resolveMeleeHits -> resolveMeleeWounds -> resolveMeleeSavesAuto
snapShootingTargets11e / buildSnapAssignments11e / resolveOverwatchShooting
previewAttack(env, shooter, target, weapon, board, opts)
pauseAttack(pauseAfterHits(h, melee)) / pauseAfterWounds(...) / clearAttackPause()   // phase_state.attack.pending
```

## Oracles

- `test/attack-pipeline-goldens.test.ts`: every 11e attack golden (`godot-attack-goldens-11e.json.gz`,
  318 ranged + 126 melee) end to end: every draw, dice block, diff, log line and board write.
- `test/attack-pipeline-paths.test.ts`: `godot-attack-pipeline-goldens-11e.json.gz` (1,024 recorded
  call programs: until_wounds, staged ranged + Command Re-roll, melee interactive / staged / auto
  saves, swing-back, snap, overwatch, preview) + a mid-attack JSON round trip of the pause payloads.
- `test/attack-gut-ports.test.ts`: `test_iss041b_resolution_11e` (11e resolve_shoot asserts),
  `test_twin_linked_pipeline`, `test_keyword_pipeline`, `test_hover_forecast` part 1 (11e).

```bash
export PATH="$HOME/bin:$PATH"   # clean 40k/ tree
godot --headless --path 40k -s tools/parity/export_attack_pipeline_goldens_11e.gd -- --require-clean --out=/tmp/ap.json
gzip -9 -n -c /tmp/ap.json > web/packages/engine/test/fixtures/godot-attack-pipeline-goldens-11e.json.gz
git status --short | grep '\.uid$'   # delete the .uid files godot creates
```

## Godot defects copied (`.llm/godot-defects-copied.md` 28-34)

X1 the auto ranged copy never applies XENOS HUNTER; X2/X3 `resolve_overwatch_shooting` computes a
wound modifier it never applies and resolves saves the 10e way; X4 AVENGE THE FALLEN reads the
live GameState; X5 `prepare_save_resolution`'s 10e cover flag reads a board key game states lack;
X6 swing-back writes `alive` / `fought_this_phase` without diffs; X7 the auto-path MELTA log condition.
