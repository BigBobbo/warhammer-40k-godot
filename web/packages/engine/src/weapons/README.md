# `src/weapons/` + `src/rules/` + `src/effects/` + `src/attack/` (checklist 2.1, leaf kernels)

Bit-exact ports of Godot's weapon / dice / stat lookups, effect flags, modifiers and per-die
attack evaluation. Two sessions ported 2.1 in parallel; the unify pass (branch
`claude/w40k-n-rules-unify`) left **one** copy of every Godot function and one entry point
per area: `./weapons`, `./rules` (everything under `src/rules/`, incl. `defaultRulesDeps`),
`./effects`, `./attack`. (`./rules-modifiers` is gone; nothing imported it.)

Oracles:
- `test/fixtures/godot-rules-kernels.json.gz` (17 armies through `ArmyListManager` + generated
  inputs with every RNG draw), checked by `test/rules-kernels.test.ts` and
  `test/weapons-gut-ports.test.ts` (380 GUT asserts).
- `test/fixtures/godot-effects-modifiers-goldens.json.gz` checked by `test/effects-modifiers-goldens.test.ts`
  (Godot-recorded deps per case), plus `test/attack-goldens-thresholds.test.ts`.
Thresholds, stat parsing and `roll_variable_characteristic` are checked by **both** suites.

| Module | Godot source |
|---|---|
| `weapons/ability-registry.ts` | `scripts/rules/AbilityRegistry.gd` (all; the only `has_ability`) |
| `weapons/parse.ts` | `RulesEngine.gd:12916-13000, 13060-13114` (parse_weapon_stats, get_unit_parsed_weapons, validate) |
| `weapons/catalog.ts` | `RulesEngine.gd:8647-8895, 9066-9135, 15535-15609` (+ `src/data/loadout` re-exports) |
| `weapons/keywords.ts` | `RulesEngine.gd:8885-9623, 9768-9827, 11044-11086, 11135-11214, 11336-11431` (incl. conversion parsing) |
| `rules/dice.ts` | `RulesEngine.gd:549-592, 9504-9525, 13001-13059`; codex `roll_dice`; `D6Roller` |
| `rules/model-stats.ts` | `RulesEngine.gd:7503-7676` |
| `rules/attached.ts` | `RulesEngine.gd:4263-4356, 11156-11162`; `CharacterAttachmentManager.attached_unit_keywords` |
| `rules/unit-abilities.ts` | `scripts/rules/UnitAbilities.gd` |
| `rules/thresholds.ts` | `RulesEngine.gd:6261-6606, 10951-11105` (S-vs-T, attached T, saves, crit hit/wound, conversion, snap, indirect, stealth, damaged) |
| `rules/modifier-ledger.ts`, `modifier-stack.ts`, `modifiers.ts`, `attack-keywords.ts` | `ModifierLedger.gd`, `RulesEngine.gd:653-805` + 11e hit-context helpers |
| `rules/deps.ts` | `WeaponDeps`, `UnitDeps`, `EngagementDeps` interfaces (each member names its Godot function) |
| `rules/default-deps.ts` | `defaultRulesDeps(tables \| ctx, engagement?)`: WeaponDeps/UnitDeps → the ports above; `NOT_PORTED_ENGAGEMENT` throws `not ported: <godot fn>` until 2.2 / 2.7 |
| `effects/*` | `EffectPrimitives.gd` |
| `attack/sequence.ts`, `attack/gather.ts` | `AttackSequence.gd` (per-die evaluation, gather identical attacks) |

Two styles, on purpose: modules that need weapons / units / engagement take injected deps
(`rules/deps.ts`) so phases call them through ctx and tests replay Godot-recorded answers;
leaf lookups (weapons, dice, model stats, attached) import directly. Phases build one
`RulesDeps` with `defaultRulesDeps(ctx)` and pass the real EngagementDeps once 2.2 lands.

Conventions: Godot's argument order, then `tables` (`{ legacy }` = `RulesEngine.WEAPON_PROFILES`,
`src/data/generated/loadout-legacy-weapons.json`, which `get_weapon_profile` consults first) or a
`LoadoutContext` for unit-level helpers. No GameState fallback: the board is always passed.
Codex calls go through `ctx.codex` (`grants_stealth`). String case / whitespace use Godot's
semantics (`data/godot-string.ts` `toUpper`/`toLower`/`stripEdges`, PCRE2 `\s` = `WS`), not JS's.

## Godot defects copied as-is (plan §10.3: fix after the Phase 4 freeze)

Also listed (with session I's effects/modifier defects) in `.llm/godot-defects-copied.md`.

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
