# `src/data/` — engine data layer (checklist 1.5)

Pure loaders over plain data: what Godot holds in memory after loading its
rules data, reproduced in TS (same keys, values, key order; ints vs floats see
below). No Godot, no DOM; nothing here reads files at runtime. Each domain:

| Domain | Godot source | Shipped data (`generated/`) | Oracle section | Test |
|---|---|---|---|---|
| `leaders/` | `LeaderPairingsLoader.gd` (Datasheets*.csv) | `leaders-pairings.json` (parsed by the TS port at build time) | `leaders` | `test/data-board.test.ts` |
| `zones/` | `DeploymentZoneData.gd` (deployment_zones/*.json) | `zones-deployment.json` | `zones` | `test/data-board.test.ts` |
| `terrain/` | `TerrainManager.gd:66-414` (terrain_layouts/*.json) | `terrain-layouts.json` | `terrain` | `test/data-board.test.ts` |
| `missions/` | `PrimaryMissionData11e.gd`, `SecondaryMissionData.gd` (11e deck), `MissionData.gd` | `missions-cards.json` (**Godot dump**) | `missions` | `test/data-missions.test.ts` |
| `csv.ts`, `stratagems/` | `FactionStratagemLoader.gd` (Factions/Detachments/Stratagems.csv), `StratagemManager` core registry + `_mark_custom_implemented_stratagems` | `stratagems-faction.json` (every CSV row parsed at build time; runtime only filters), `stratagems-core.json` (**Godot dump**: core registry, codex "implemented" registries) | `stratagems`, `stratagems_core` | `test/data-stratagems.test.ts` |
| `loadout/` | `UnitLoadoutResolver.gd`, `RulesEngine.gd:7677-8735` (MA-LOADOUT stamping, `get_unit_weapons`), `RulesEngine.WEAPON_PROFILES/UNIT_WEAPONS` | `loadout-index.json` (40kdc ingest at build time), `loadout-legacy-weapons.json` (**Godot dump**) | `loadout` | `test/data-loadout.test.ts` |
| `army/` | `ArmyListManager.load_army_list` + codex list-build hooks (`army/listbuild/*`), `validate_army_construction_points`, `ArmyDetachments11e`, `EnhancementRules11e` (data side), `apply_army_to_game_state` (pure part, incl. Ork/Custodes BATTLELINE grants), `army_allowlist.json` | `army-40kdc.json` (enhancement/detachment records cut to the fields read), `army-allowlist.json` | `army` (17 bundled armies + 12 edge cases from `datagoldens/army_edge_cases.json`, × players 1/2) | `test/data-army.test.ts` |
| `abilities/` | `UnitAbilityManager.ABILITY_EFFECTS`, `EffectPrimitives.gd` constants | `abilities-tables.json` (**Godot dump**) | `abilities` | `test/data-abilities.test.ts` |

Shared: `godot-string.ts` (strip_edges, to_lower/to_upper, FileAccess.get_line),
`build.ts` (the `build:data` CLI).

## Two kinds of domain

- **Parsed** (CSV/JSON files): `<domain>/build.ts` runs the ported parser over
  the raw files under `40k/` and writes `generated/<domain>-*.json`. The runtime
  classes take that JSON. The test checks (1) the committed file equals a fresh
  build and (2) the TS output deep-equals Godot's loader output.
- **Godot dump** (tables built in GDScript code: mission cards, ability table,
  effect vocabulary): the shipped JSON is cut from the Godot golden by
  `<domain>/build.ts`, so regenerate the golden first. The tests check the TS
  query APIs against Godot's query results.

## Fidelity rules (from the comparer, `test/support/godot-golden.ts`)

- Key order is compared, except that JS always puts integer-like keys
  (`"0"`, `"12"`) first; those are compared as a set and counted.
- Godot floats are written with a `.`; a golden float must match bit for bit.
  An **integral** Godot float (e.g. every number `JSON.parse` returns: `100.0`)
  matches a JS `100`: JS numbers cannot carry the int/float tag (same convention
  as `src/state/canonical.ts`). Where this matters (`str(100.0) == "100.0"`),
  the port does what Godot does explicitly.
- Godot `Vector2` values are `GodotVector2` (float32 components) and
  `PackedVector2Array` is `GodotPackedVector2Array` (`src/state/schema.ts`).
- JSON is parsed with `parseGodotJsonText` (Godot's strtod).

## Parity sources for state (decision 8)

- `terrain/LAYOUT_SOURCE` = `godot-terrain_layouts` → `board.layout_source`.
- `missions/CARD_DATA_VERSION` = `40kdc-1.0.19` → `board.card_data_version`.

Adding these fields to the state schema belongs to the state owner.

## Not ported (and why)

- Terrain: rotated legacy rectangles and rotated walls (`Vector2.rotated`,
  float32 sinf/cosf); unreachable with the shipped layouts (all 2,010 pieces are
  polygons, no walls) — they throw. Unrotated rectangles/walls are ported but
  have no oracle.
- Deployment zones: the four hardcoded layouts other than Hammer and Anvil
  (only reachable without the JSON files).
- Missions: 10e deck/scoring (decision 1) and the UI text helpers
  (`describe_rule`, `get_scoring_lines`, `get_mission_instructions`).
- Stratagems: `StratagemManager.load_faction_stratagems_for_player` (needs the
  army detachment helpers) and the use/validate/apply half (Phase 2).
  `SMCodex11e.gd`/`SWCodex11e.gd` read no CSV; their registries are in the dump.
  The Godot section takes ~65 s (the loader re-parses the CSV per call).
- Loadout: `get_weapon_profile` (needs AbilityRegistry / `_parse_damage`, rules
  engine), the `[MA-LOADOUT]` log lines, the edition-10 branch. Units are
  mutated in place, as in Godot; the board is passed in (no GameState fallback).
- Army: `validate_army_construction_11e` (not called by load; needs
  CustodesKatah), `validate_army_structure`, cloud/user:// sources, log-only
  checks (MA-2/MA-3, `_validate_model_profiles`); the load-failure message text
  (Godot only prints it). (`_unit_terms` and `get_layouts_for_matchup` now sort
  with `compat/sort.ts` godotSortCustom, Godot's unstable order.)
  Edge-case inputs: `python3 -I 40k/tools/parity/datagoldens/make_army_edge_cases.py 40k/tools/parity/datagoldens/army_edge_cases.json`.
- Abilities: applying effects (`EffectPrimitives.apply_effects` & co): Phase 2.

## Regenerate

```bash
# 1. Godot oracles (from the repo root, Godot 4.4.1; commit 40k/ first — the
#    exporter refuses tracked changes under 40k/ without --allow-dirty)
export PATH="$HOME/bin:$PATH"
OUT=/tmp/data-goldens
godot --headless --path 40k -s tools/parity/export_data_goldens.gd -- --out-dir=$OUT   # [--only=leaders,zones,...]
for f in $OUT/godot-data-*.json; do gzip -9 -n -c "$f" > web/packages/engine/test/fixtures/$(basename "$f").gz; done

# 2. Shipped data (after the goldens, for the Godot-dump domains)
cd web/packages/engine && npm run build:data      # or: node src/data/build.ts missions abilities
npm test
```

Section scripts live in `40k/tools/parity/datagoldens/<section>.gd` (not
`data_*`: `.gitignore` ignores `data_*/`), each with
`static func export(root) -> Dictionary`. The writer is
`40k/tools/parity/data_goldens_lib.gd` (insertion-ordered keys, lossless floats).
