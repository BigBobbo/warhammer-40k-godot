# `src/damage/` — allocation and damage chain (checklist 2.4) + destruction (2.5 damage half)

Statement-for-statement ports at edition 11 (plan §10.1: 10e branches not ported). Every die comes
from the `DiceRng` passed in, in Godot's draw order. Godot mutates the board it is given and returns
the same writes as diffs; these ports do the same on the caller's working board.

| Module | Godot source |
|---|---|
| `allocation.ts` | `scripts/rules/Allocation.gd` (05.03 groups, 05.04 save rolls, 06.02 mortal, 24.10 devastating) |
| `casualty-preference.ts` | `scripts/rules/CasualtyPreference.gd` (AI / network / auto-allocate gates from `ctx.seats`, `ctx.settings`) |
| `fnp.ts` | `RulesEngine.gd:9945, 16699-16869` |
| `damage.ts` | `RulesEngine.gd:4057, 16450, 16664-16697` (10e-only damage functions listed, not ported) |
| `allocation-11e.ts` | `RulesEngine.gd:3625-4398` (save bridge, batch, precision, attached fold, dice normalisation) |
| `mortal-wounds.ts` | `RulesEngine.gd:3867-3925, 10725, 16870` |
| `hazardous.ts` | `RulesEngine.gd:11423-11747`, `AttackSequence.hazard_rolls` |
| `allocate-saves.ts` | `AllocationGroupOverlay.gd:693-1186` (rules part) as the `ALLOCATE_SAVES` resolution |
| `deadly-demise.ts` | `RulesEngine.gd:16923-17072, 17472-17533`, `UnitAbilityManager.gd:4205-4239` |
| `transport-destruction.ts` | `RulesEngine.gd:17074-17470` |
| `destruction.ts` | `ShootingPhase.gd:297-467` ≡ `FightPhase.gd:393-557` (one kill scan, `.llm/port-inventory/destruction-copies-diff.md`) |

Injected (not ported here): [PRECISION] visibility (`CharacterGroupVisible`: TerrainManager hidden
gate + LoS), terrain set-up blockers for emergency disembarks (`terrainBlocks`), the Command Re-roll
availability, the stratagem-window guard and Deadly Demise hold, Fight On Death, the secondary-mission
destroyed report. Codex parts go through `ctx.codex` hooks (no-op in Phase 2).

## Oracles

- `test/damage-attack-goldens.test.ts`: the 11e attack goldens from their recorded wound stage (444 cases).
- `test/fixtures/godot-allocation-damage-goldens.json.gz` from `40k/tools/parity/export_allocation_damage_goldens.gd`
  (`test/damage-allocation-goldens.test.ts`, `test/damage-destruction.test.ts`).

```bash
export PATH="$HOME/bin:$PATH"   # clean 40k/ tree
godot --headless --path 40k -s tools/parity/export_allocation_damage_goldens.gd -- --require-clean --out=/tmp/ad.json
gzip -9 -n -c /tmp/ad.json > web/packages/engine/test/fixtures/godot-allocation-damage-goldens.json.gz
git status --short | grep '\.uid$'   # delete the .uid files godot creates
```

## Godot defects copied (`.llm/godot-defects-copied.md` 9-12)

D-DMG-1 pool mortal wounds ignore 06.02 CHARACTER-last; D-DMG-2 melta budget differs between the batch
and auto paths; D-DMG-3 CAREEN! moves models without diffs (the port reports them); D-DMG-4 the kill
scan's once-per-phase guard differs between Shooting and Fight (`forgetRevived`).
