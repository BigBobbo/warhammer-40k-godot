# `src/weapons/` + `src/rules/{dice,model-stats,attached,unit-abilities,thresholds}` (checklist 2.1, leaf kernels)

Bit-exact ports of Godot's weapon / dice / stat lookups. Oracle:
`test/fixtures/godot-rules-kernels.json.gz` (17 armies through `ArmyListManager` + generated
inputs with every RNG draw), checked by `test/rules-kernels.test.ts`.

| Module | Godot source |
|---|---|
| `weapons/ability-registry.ts` | `scripts/rules/AbilityRegistry.gd` (all) |
| `weapons/parse.ts` | `RulesEngine.gd:12916-13000, 13082-13114` |
| `weapons/catalog.ts` | `RulesEngine.gd:8647-8895, 9066-9135, 15535-15609` (+ `src/data/loadout` re-exports) |
| `weapons/keywords.ts` | `RulesEngine.gd:8885-9623, 9768-9827, 11044-11086, 11135-11214, 11336-11431` |
| `rules/dice.ts` | `RulesEngine.gd:549-592, 9504-9525, 13001-13059`; codex `roll_dice` |
| `rules/model-stats.ts` | `RulesEngine.gd:7503-7676` |
| `rules/attached.ts` | `RulesEngine.gd:4263-4356, 11156-11162`; `CharacterAttachmentManager.attached_unit_keywords` |
| `rules/unit-abilities.ts` | `scripts/rules/UnitAbilities.gd` |
| `rules/thresholds.ts` | `RulesEngine.gd:6272-6304, 6487-6593, 10951-11042` |

Conventions: Godot's argument order, then `tables` (`{ legacy }` = `RulesEngine.WEAPON_PROFILES`,
`src/data/generated/loadout-legacy-weapons.json`, which `get_weapon_profile` consults first) or a
`LoadoutContext` for unit-level helpers. No GameState fallback: the board is always passed.
Codex calls go through `ctx.codex` (`grants_stealth`).

## Godot defects copied as-is (plan §10.3: fix after the Phase 4 freeze)

| Id | Defect | Where |
|---|---|---|
| D-DICE-1 | `roll_variable_characteristic` does not roll `NdN+M` / `ND3`: falls to `to_int()` → `2D6+2` = 262, `3D6+3` = 363, `2D3` = 23 fixed. Shipped: Ghazghkull "Mork's Roar – Point Blank" (orks.json, A 2D6+2), Stompa "Supa-gatler – Point Blank" (recon_stomps.json, A 3D6+3) | `rules/dice.ts` |
| D-DICE-2 | `"1.5"` → 1 (to_int stops at '.') | `rules/dice.ts` |
| D-PARSE-1 | `_parse_dice_notation("2D6+2")` → `{2, 12}` (bonus dropped) | `weapons/parse.ts` |
| D-CAT-1 | Legacy `WEAPON_PROFILES` ids (boltgun, slugga, …) shadow datasheet weapons | `weapons/catalog.ts` |
| D-CAT-2 | Profile = first matching weapon of the first unit (same-named weapons collide across datasheets) | `weapons/catalog.ts` |
| D-CAT-3 | A weapon with an empty `keywords` array gets keywords appended in place by a query (latent: no shipped army has the key) | `weapons/catalog.ts` |
| D-CAT-4 | Profile `attacks`/`damage` of `2D6+2` → 262, `2D6` → 26 (display ints; rolls use `*_raw`) | `weapons/catalog.ts` |
| D-CAT-5 | AP `"2"` (no sign) is +2 in profiles, −2 in `_parse_ap_value` | `weapons/catalog.ts` |
| D-CAT-6 | `get_unit_melee_weapons` keys models `"m<index>"`, not by model id | `weapons/catalog.ts` |
| D-KW-1 | Keyword tests are substring tests on `special_rules` (`"lance"` matches `"balance"`) | `weapons/keywords.ts` |
| D-ENV-1 | `get_critical_wound_threshold` uses the attached-unit keyword union only when the CharacterAttachmentManager node exists; the port always does (live-game behaviour) | `rules/thresholds.ts` |

## Regenerate

```bash
export PATH="$HOME/bin:$PATH"   # clean 40k/ tree (the exporter refuses tracked changes)
godot --headless --path 40k -s tools/parity/export_rules_kernels_goldens.gd -- --out=/tmp/rk.json
gzip -9 -n -c /tmp/rk.json > web/packages/engine/test/fixtures/godot-rules-kernels.json.gz
git status --short | grep '\.uid$'   # delete the .uid files godot creates
```
