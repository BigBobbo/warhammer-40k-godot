# Port inventory: synthesis and Phase 1–3 port checklist

Status: synthesis written 2026-12-21. It covers the seven subsystem reports in this folder and checks their disagreements against the code.
Plan: `.llm/web-migration-plan.md` (§2.3 engine rules, §3 parity oracles, §4 phases, §9 decisions).

How to read this file:
- Paths are relative to `40k/` unless they start with `web/`, `.llm/` or `tools/`.
- "Read" means I checked the claim in the code by reading it.
- "Bundle" means the replay-bundle fixture `web/packages/engine/test/fixtures/replay-bundle-asym-1001.json.gz`, which I opened with Python.
- Nothing in this synthesis was run in Godot.

| Report | Scope |
|---|---|
| [core-state.md](core-state.md) | GameState, GameManager, PhaseManager, TurnManager, serializer, save/load, ActionLogger, replay |
| [phases.md](phases.md) | `phases/*.gd` (13 files) |
| [rules-engine.md](rules-engine.md) | `RulesEngine.gd`, `scripts/rules/**` |
| [stratagems-abilities.md](stratagems-abilities.md) | StratagemManager, UnitAbility/FactionAbility managers, EffectPrimitives, loaders, the four codex armies |
| [missions.md](missions.md) | MissionManager, SecondaryMissionManager, ScoringPhase, TerrainManager layouts, mission and zone data |
| [ai.md](ai.md) | AIDecisionMaker, AIPlayer, benchmark runner, plans, profiles |
| [leaked-ui-rules.md](leaked-ui-rules.md) | Rules logic inside controllers, Main.gd, NetworkManager, dialogs and overlays |

---

## 0. Decisions needed (answer these first)

Decisions 1, 2 and 7 block Phase 1. Decisions 3–6 block Phase 2 or 3.

| # | Question | Recommendation | Why it matters |
|---|---|---|---|
| D1 | **Does the JS engine port 10e?** RulesEngine has 85 edition branches, the phases 124, and StratagemManager and FAM about 65. | **Port 11e only.** Add a new exporter `tools/parity/export_attack_goldens_11e.gd` to replace the 63 attack goldens, which are 10e-only. | Porting 10e doubles the branches. Dropping 10e removes about 3–4k lines of codex/manager code, about 1.3k lines of missions code and the 10e `WoundAllocationOverlay` path, but leaves the 10e attack goldens without a JS counterpart. |
| D2 | **Should canonical state keep px and int enums until the Phase 4 freeze?** Plan rule 2.3.1 says inches and string enums. | **Yes.** Keep px (40 per inch) and int enums in the canonical state through Phase 3. Provide inch and string *views* at the API/UI edge. Convert with one save migration after the freeze. | Every hash oracle hashes px and int values, e.g. bundle snapshot 100: `{x: 215.90087890625, y: 490.0948181152344}`, `meta.phase: 9`. Converting earlier breaks all of them. See C1. |
| D3 | **Godot-side oracle fixes before more bundles are exported** (each is a small change in `40k/`). | Make all four, then regenerate the bundles: (a) `AIPlayer.gd:3106` draws from the AI RNG to name a visual node; (b) give Big Booms a seed (`UnitAbilityManager.gd:3824-3828`, caller `ShootingPhase.gd:1557` passes none); (c) record AI window decisions in the bundle exporter; (d) add explicit id tie-breaks to the sorts listed in §5 N9. | Without these, bundles contain rolls and decisions the JS engine cannot reproduce from the action stream. |
| D4 | **How can Phase 2's exit ("bundles without faction rules replay hash-identical") be met?** All 17 army JSONs in `armies/` belong to the four codex factions, and the only bundle is Custodes (Lions of the Emperor) vs Orks (Kult of Speed), with `CALL_WAAAGH` and `USE_UNLEASH_THE_LIONS`. | Add **codex-free fixtures**: the same datasheets with the faction or detachment set to one that has no codex module. Generate Phase 2 bundles from those. Keep the replayer's "first divergent action" report for the codex bundles. | As written, the exit criterion cannot be produced (C7). |
| D5 | **Phase 2 order.** | Port the stratagem/event **window framework** at the start of the phase work, not last (plan item 2.8). Port the **mission core** (objectives, control, secondary deck and draw) before the Command phase, not as item 2.7. | Every phase opens windows. Command-phase entry draws secondaries and checks objectives (`CommandPhase.gd:94-184`), so the bundle diverges there without them (C5). |
| D6 | **Phase 3 order after Orks/Custodes.** | Port the **Astartes base** (`SWCommon` + the rules half of `SWArmyRules11e`) together with Space Marines, then Space Wolves proper. | All 12 Space Marines files preload `space_wolves/SWCommon.gd` (grep 12/12), and Combat Doctrines live in `SWArmyRules11e`. This keeps the decided SM → SW order; only the location of the shared layer changes (C6). |
| D7 | **Terrain and card data source.** (a) Godot reads `terrain_layouts/*.json`; the calc and terrain apps use geometry rebuilt from the Event Companion PDF. (b) Godot's primary cards cite 40kdc 1.0.19 with 21 rules marked approximate; the calc's are generated from 1.4.5. | Keep Godot's data for parity through Phase 3, and add `board.layout_source` and `meta.card_data_version` to the state. Diff both pairs now. Move Godot onto the corrected data before the Phase 4 freeze, then regenerate the oracles. | Replay parity needs Godot's data; the product wants the corrected data. |

Already decided (plan §9, §2.3.3): Orks and Custodes first; freeze Godot at the start of Phase 4; until Phase 2, the web engine mirrors Godot's shared test-seed counter (`web/packages/engine/src/rng/seeds.ts`).

---

## 1. Totals per subsystem

Sizes use the plan's scale: S < 2k, M 2–10k, L 10–30k, XL > 30k lines to port.

The purity mix is my estimate from each report's per-area purity column, weighted by lines:
- **P** = pure or data
- **R** = reads state only
- **A** = autoload-coupled or signals
- **T/IO** = timers/frames, file or network IO
- **UI** = scene-tree or UI code

| Subsystem (report) | Files | Lines (`wc -l`) | Unique lines¹ | Port in Ph 1–3 (est.) | Drop / defer | Purity mix (est.) | Phase | Size |
|---|---:|---:|---:|---:|---|---|---|---|
| Core state + pipeline ([core-state](core-state.md)) | 13 | 9,976 | 9,976 | ~6.6k | SaveLoadManager 1.7k, replay playback ~0.8k, GameEventLog 0.8k and BoardState → Ph 5 | P 35 / R 25 / A 25 / T-IO 15 | 1 (hooks 2–3) | M |
| Phases ([phases](phases.md)) | 13 | 39,759 | 39,759 | ~37k (Ph 2 ~34k, codex-in-phase ~2.9k → Ph 3) | Dialogs, visuals and DeploymentController wiring ~2k → Ph 5 | R 55 / A 35 / UI+T 10 | 2 (3) | XL |
| Rules engine ([rules-engine](rules-engine.md)) | 33 | 24,018 | 23,798 | ~20k (the four attack copies, ~5.8k, collapse to one pipeline of ~2.5–3k) | 10e branches (D1) | P+R 75 / A 25 (no signals, timers or IO) | 1–2 (hooks 3) | L |
| Stratagems / abilities / codex ([stratagems-abilities](stratagems-abilities.md)) | 52 | 51,977 | 51,624 | ~40k (framework 9k incl. 3.7k data export; loaders 1.9k; codex 37k) | 10e code 3–4k (D1); ~102 `ai_*` scorers (4–5k) → Ph 4 | R/A 85 / P-data 10 / IO 3 / UI 1 | 1 (loaders), 2 (framework), 3 (codex) | XL |
| Missions ([missions](missions.md)) | 8 | 12,044 | 10,632 | ~6.1k + data | 10e scoring and data ~1.3k; marker visuals and text → Ph 5 | R 50 / A 35 / P-data 15 | 1 (data), 2 | M |
| Rules leaked into UI ([leaked-ui-rules](leaked-ui-rules.md)) | 46 | ~63,000 surveyed | ~10.4k rules-bearing span | ~3–4k true rules → engine | Rest: delete duplicates, rewrite as UI in Ph 5, AI helpers in Ph 4 | mixed | 2 (Ph 4–6 parts) | M |
| AI ([ai](ai.md)) | 13 (+12 UI) | 38,376 (+4,125) | 38,376 | `engine/compat` only (~0.5k) | Everything else → Ph 4 | R 60 / A 30 / T-IO 10 | 4 | L |
| **Not inventoried** (found while totalling, §1.1) | ~15 | ~15.1k | ~10.5k | ~8–9k | | | 1–2 | M |
| **Total** | | | **~184.7k** | **~120k** | | | | |

¹ Unique lines remove double counting: `StateSchema`, `GameConstants` and `ReplayVerifier` (220 lines) are counted under core-state; `AbilityRegistry` and `UnitAbilities` (353) under rules-engine; `ScoringPhase` (1,412) under phases. The total excludes leaked-UI lines (they sit in UI files) and counts NetworkManager once. It comes to 184.7k lines, which matches the plan's "~188k logic". The ~120k for Phases 1–3 matches the plan's Phase 1 (M) + Phase 2 (~70k) + Phase 3 (~40k).

### 1.1 Logic that no report covers (gap)

`missions.md` says the TerrainManager query half is "owned by the geometry inventory", but no geometry inventory exists in this folder. The closest thing is `.llm/geometry-port-spec.md` (591 lines; it appeared, untracked, while this file was being written). It catalogues the geometry functions, the float32 emulation rules and the tolerances, and it pairs with `tools/parity/export_geometry_goldens.gd`. Use it as the source for checklist item 1.6. It does not cover transports, army/loadout or the two controllers below.

| Area | Files (lines) | Needed by | Existing oracle |
|---|---|---|---|
| Geometry / LoS / bases | `Measurement.gd` 544, `EnhancedLineOfSight.gd` 793, `LineOfSightManager.gd` 429, `scripts/bases/*` 677; TerrainManager queries ~970 (counted under missions) | Everything (checklist item 1.6) | `godot-geometry-goldens.json` (2.8 MB, already exported by `export_geometry_goldens.gd`) |
| Transports / attachments | `TransportManager.gd` 852, `TransportFactory.gd` 175, `CharacterAttachmentManager.gd` 311 | Deployment, movement, shooting (Firing Deck), destruction | `test_transport_audit_2026_07.gd`, `test_iss058_disembark_11e.gd` |
| Army list / loadout | `ArmyListManager.gd` 2,068, `scripts/UnitLoadoutResolver.gd` 845 | Weapon catalog, serializer migration 1.2→1.3 (`ABILITY_NAME_CANON`) | `test_loadout_resolution.gd`, `test_melee_datasheet_kits.gd` |
| Modifier ledger | `scripts/ModifierLedger.gd` 210 | Every attack path; appears in dice records | attack goldens (`modifier_ledger`) |
| Controllers with leaked rules | `DeploymentController.gd` 3,693 (4 direct state writes), `DisembarkController.gd` 682 | Deployment, disembark | none |
| Settings that change rules | `SettingsService.gd` 1,041 (only `unit_skips_collision` and auto-allocate matter) | Overlap checks, casualty choice | none: becomes `ctx.settings` |
| Multiplayer | `NetworkManager.gd` 3,594 (partly covered by leaked-ui-rules §2.6) | Phase 6 | `test_iss015_mp_seed_sync.gd` |

---

## 2. Contradictions between reports, and how they resolve

| # | Contradiction | Resolution (evidence) |
|---|---|---|
| C1 | **Position units.** phases.md §3 and missions.md §2.4 store `{x,y}` "in inches per §2.3.1". core-state R5 and rules-engine §4.6 say to keep px. A third position appeared while this file was being written: `.llm/geometry-port-spec.md` §1 puts **inches at the public geometry API**, with kernels converting losslessly on entry (`Math.fround(in * 40)` recovers the exact Godot float32 px). | **Keep px and int enums in the stored state** until the freeze (D2). Read: positions are written in px (`GameManager.gd:315-325`, `GameState.gd:365-376`). In the bundle, positions are float32-exact px values and `meta.phase` is an int. The hash covers units, so inch conversion changes it. Px values also sit in many non-position paths: action payloads (`model_positions[]`, `movements.<key>`, `_ai_assignment.objective_pos`), `active_moves`, and board zones and objectives (bundle `state_type_report`). Storing inches would need a per-path conversion for the hash view and for replayed payloads. The geometry spec's inch API is compatible with this: callers pass `px/40` and the kernels recover px exactly. So the two choices do not conflict; only the stored form is decided here. |
| C2 | **Test-seed counter.** rules-engine H1/H3 and core-state §3 say "drop it, per-action seeds only". stratagems N1 says to mirror it. | **Mirror it until Phase 2** (plan §2.3.3, already in `seeds.ts`). Read: `RulesEngine.gd:557-571` (`hash([test_mode_seed, ++counter])`). In `make_rng` (`:624-634`), test mode takes priority over the network seed. The bundle records `rng_mode: test_mode_seed` with 0 of 876 actions carrying `payload.rng_seed`. The rules-engine "drop" advice applies only after Phase 2, when Godot is also moved to per-action seeds. That step needs a Godot change and regenerated bundles. |
| C3 | **Which hash the bundles carry.** stratagems §3 says "`replay_hash` covers units, players, factions + 6 meta fields". missions §3 says `{units,players,factions,meta}`. | Bundles use **`NetworkManager.compute_state_hash`**: units, players, factions, and **all** of meta except `created_at`, `game_id` and `version`. Read: `export_replay_bundle.gd:123-125`, `NetworkManager.gd:3353-3373`. `ActionLogger.replay_hash` (6 meta keys, `ActionLogger.gd:410-427`) is used only by ReplayVerifier and the iss021/iss029 tests. Both reports' substantive point holds: neither hash covers `board`, mission, secondary, stratagem or ability state. Values that do live in meta (`meta.dispositions_11e`, `meta.mission_type`) are covered. |
| C4 | **Size of leaked UI rules.** The plan says 15–20k lines. leaked-ui-rules says 10.4k of function span, about 3–4k of true rules. | **~3–4k to port, plus 1.5–2.5k** from the two uninventoried controllers (§1.1). Everything else is UI, AI helpers (Ph 4) or duplicates to delete. |
| C5 | **Phase 2 order.** The plan puts the stratagem framework last (2.8) and missions before it (2.7). phases.md wants windows first. | **Use the topological order in §4.** BasePhase windows are opened by every phase (`BasePhase.gd:456-1057`). Command entry calls `SecondaryMissionManager.setup_tactical_deck` / `draw_missions_to_hand` (which use its own RNG) and `MissionManager.check_all_objectives` (`CommandPhase.gd:50-227`), so the first COMMAND transition in any bundle needs the mission core. |
| C6 | **Codex order.** The plan says Space Marines then Space Wolves. stratagems R6 says SM builds on SW files. | Both hold. grep: all 12 `codex/space_marines/*.gd` reference `space_wolves/SWCommon.gd`. Port `codex/astartes` (SWCommon + the doctrines rules) with Space Marines, and SW proper afterwards. The `astartes/doctrines` ↔ `space-marines/detachments-b` cycle (`SWArmyRules11e.gd:407`) is broken with a hook. |
| C7 | **Phase 2 exit vs available fixtures.** The plan wants bundles with no faction rules. No report checked whether such a bundle can exist. | It cannot today (D4). `armies/` holds only Orks, Custodes, SM and SW lists. Bundle action types include `CALL_WAAAGH` and `USE_UNLEASH_THE_LIONS`. |
| C8 | **Codex hook interface.** rules-engine calls it `RulesHooks` in `engine/rules/hooks.ts`; stratagems calls it `FactionHooks` in `engine/codex/hooks.ts`; missions has an `ocModifiers[]` registry; core-state has a "codex hook registry"; phases has `onPhaseStart/windowOffers/movesThrough/postShot`. | **One module, `engine/src/codex/hooks.ts`**, with typed sections: attack (hit/wound/AP/damage/FNP/invuln/re-roll), offers/windows, phase lifecycle, movement, OC/detection, stratagem cost, doctrines. No-op defaults ship in Phase 1 (item 1.4). Codex modules register implementations in Phase 3. This also breaks the Godot preload cycles. |
| C9 | **Pipeline cycle in the graphs.** core-state has `core/pipeline → phases/*`; phases has `phases/base → core(pipeline)`. | Make the **phase registry injected**: `core/pipeline` takes a `PhaseRegistry` from ctx, and the package entry point wires the phases in. Codex and stratagem modules depend only on `engine/phases/state` (the `phase_state` types), never on phase logic. phases.md already requires this for codex. |
| C10 | **Undo.** core-state R2 said "likely a no-op, traced not run". | **Confirmed by reading.** `GameManager.apply_action` builds reverse diffs after `process_action` (`GameManager.gd:30-41`). For delegated types that is `_delegate_to_current_phase` → `execute_action` (`:968-990`), which has already applied the diffs at `BasePhase.gd:242`, so the "reverse" holds post-action values. Not run. Design `core/undo.ts` from the intended semantics; do not use Godot undo as an oracle. |
| C11 | **MORALE next phase.** The two tables disagree (GameManager → DEPLOYMENT, PhaseManager → COMMAND). | Read: `GameManager.gd:1129-1131`, `PhaseManager.gd:396-397`. `transition_to_phase` remaps MORALE to COMMAND (`PhaseManager.gd:103-105`), so the table entry never matters. Port PhaseManager's table. **Side effect:** the only caller of `return_aircraft_to_reserves` (11e 23.02) is the TurnManager MORALE branch (`TurnManager.gd:72-87`), which a transition cannot reach. The aircraft return is probably dead in Godot. Not run; confirm with a Godot test before porting it either way. |
| C12 | **"Unseeded" sites.** phases.md lists Psychic Veil (`CommandPhase.gd:2662`) beside Big Booms as unseeded. | They differ. Psychic Veil uses `RNGService.new(-1)`, which takes the test counter in benchmark mode (`RulesEngine.gd:565-568`), so it is deterministic in bundles. Big Booms builds a raw `RandomNumberGenerator` and calls `randomize()` (`UnitAbilityManager.gd:3824-3828`), so it is never deterministic. Big Booms does not fire in asym-1001: the Stompa's weapon lists in actions 248, 427 and 760 have no supa-kannon. |
| C13 | **float32.** core-state: "probably float32, I did not check build flags". | **Confirmed.** ai.md's Godot 4.4.1 probe found `Vector2(0.1,0).x != 0.1`, and the bundle stores float32-exact positions (e.g. 490.0948181152344). |
| C14 | **Is the bundle on disk?** core-state says `replay-bundle-asym-1001.json.gz` "is not on disk yet". | It is now: 876 actions, `completed`, 5 rounds, snapshots every 25 actions, 0 payload seeds. `godot-geometry-goldens.json` and `export_geometry_goldens.gd` also exist now. |
| C15 | **Size scales.** phases and rules-engine size areas as S < 300 / M < 1000 / L; ai.md and the plan use S < 2k / M < 10k. | Per-area tables in the reports keep their own scale. This file uses the plan's scale. |

---

## 3. Module dependency graph

Arrows point **from a module to what it depends on**. Dotted arrows are runtime registrations through `ctx` (no import).

Node groups:
- `(exists)` marks code already in `web/packages/engine/src`.
- `codex/*` modules must not import `phases/*`.
- `ai`/`sim` are Phase 4 and shown only as consumers.

```mermaid
graph TD
  rng["engine/rng (exists)"]
  hash["engine/state canonical+hash (exists)"]
  compat["engine/compat: fround Vector2, godotSort, gdRound, intDiv"]
  consts["core: constants, schema, paths"]
  diff["core/diff (+reverse)"]
  ctx["engine/context + codex/hooks (no-op)"]
  pstate["phases/state (phase_state types)"]
  events["engine/events"]
  data["data/*: csv, stratagems, ability table, missions, zones, layouts, leader pairings, enhancements"]
  loadout["data/armies loadout + legacy weapon table"]
  geom["geometry: measure, bases, coherency, engagement, placement, clamp, polygon"]
  terrain["terrain + LoS + cover"]
  ser["serializer + snapshot (.w40ksave)"]
  coreq["core: queries, history, turn-order"]
  pipe["core: pipeline, phase-machine, turn-end, undo, decision/authority"]
  replay["log/action-log, replay/verify, tools/parity/replayer"]
  effects["effects (EffectPrimitives) + abilities/registry"]
  weapons["rules: dice, weapons parse/catalog/keywords"]
  mods["rules: modifiers, modifier-stack, ledger, attack/sequence, thresholds, model-stats, attached"]
  target["rules: targeting, shootingtypes, validate/shoot"]
  mobj["missions core: zones, objectives, objectiveRange, oc, control, secured, kills, vp"]
  alloc["rules: allocation, casualty-preference, fnp, damage, saves, mortal-wounds, allocation-11e, hazardous"]
  transp["transports, attachments, deadly-demise, transport-destruction, destruction"]
  attack["rules/attack: one pipeline (ranged, overwatch, melee) + reroll + preview_attack"]
  movr["rules: movetypes, movement, charge, fight, fight-sequencer, reactive-move, battleshock, coherency"]
  msec["missions: primary11e, secondary deck/conditions, actions registry"]
  abil["abilities: unit, auras, faction (generic)"]
  strat["stratagems: registry, validate, use, apply, effects, core stratagems"]
  windows["windows: queue, follow-ups, event windows"]
  base["phases/base"]
  setup["phases: formations, roll-offs, deployment, redeployment, scout"]
  cmd["phases/command"]
  mov["phases/movement"]
  sh["phases/shooting"]
  ch["phases/charge"]
  fi["phases/fight"]
  sc["phases/scoring + game-end"]
  preview["preview/* (UI + AI queries)"]
  ccommon["codex/common + dispatcher"]
  orks["codex/orks (+ ork stratagems)"]
  cus["codex/custodes"]
  ast["codex/astartes (SWCommon, doctrines)"]
  sm["codex/space-marines"]
  sw["codex/space-wolves"]
  ai["ai + sim (Phase 4)"]

  hash --> rng
  diff --> consts
  ctx --> consts
  pstate --> consts
  events --> consts
  loadout --> data
  geom --> compat
  geom --> consts
  terrain --> geom
  terrain --> data
  ser --> diff
  ser --> data
  ser --> terrain
  coreq --> consts
  coreq --> geom
  pipe --> coreq
  pipe --> diff
  pipe --> ctx
  pipe --> pstate
  pipe --> events
  pipe --> rng
  replay --> pipe
  replay --> ser
  replay --> hash
  effects --> ctx
  weapons --> rng
  weapons --> loadout
  weapons --> effects
  mods --> weapons
  mods --> terrain
  target --> mods
  mobj --> geom
  mobj --> terrain
  mobj --> mods
  alloc --> mods
  alloc --> mobj
  alloc --> diff
  transp --> alloc
  attack --> target
  attack --> alloc
  attack --> transp
  movr --> mods
  movr --> mobj
  movr --> transp
  msec --> mobj
  msec --> data
  abil --> effects
  abil --> mobj
  strat --> abil
  strat --> attack
  strat --> movr
  strat --> data
  windows --> strat
  windows --> pstate
  base --> pipe
  base --> windows
  setup --> base
  setup --> transp
  setup --> abil
  cmd --> base
  cmd --> msec
  cmd --> movr
  mov --> base
  mov --> movr
  mov --> attack
  sh --> base
  sh --> attack
  sh --> msec
  ch --> base
  ch --> movr
  ch --> attack
  fi --> base
  fi --> movr
  fi --> attack
  sc --> base
  sc --> msec
  sc --> movr
  preview --> attack
  preview --> movr
  preview --> msec
  ccommon --> ctx
  ccommon --> pstate
  ccommon --> strat
  orks --> ccommon
  cus --> ccommon
  ast --> ccommon
  sm --> ast
  sw --> ast
  sw --> sm
  pipe -. PhaseRegistry injected .-> base
  orks -. registers hooks .-> ctx
  cus -. registers hooks .-> ctx
  sm -. registers hooks .-> ctx
  sw -. registers hooks .-> ctx
  ai --> preview
  ai --> pipe
  ai --> compat
```

Cycles in Godot that this graph removes:
1. codex ↔ RulesEngine / EffectPrimitives / StratagemManager: removed by registering through hooks.
2. MissionManager ↔ SecondaryMissionManager: MM calls SMM's private zone helpers 8 times. Extract `missions/zones` into `mobj`.
3. `astartes/doctrines` ↔ `space-marines/detachments-b`: add a `doctrineExtraSource` hook.
4. `core/pipeline` ↔ `phases/*`: the phase registry is injected (C9).
5. Three Ork codex files that preload each other: they become one module set behind `codex/orks`.

---

## 4. PORT CHECKLIST, Phases 1–3 (topological order)

How to read the list:
- Each item lists its module, the Godot sources, its dependencies (by item number), its oracles and its size.
- An item counts as done only when its oracles pass in Vitest/`node --test`.
- The replay bundle stays the end-to-end check. `tools/parity/replayer` reports the first divergent action and its diff.
- `[new]` marks an oracle that does not exist yet and needs a new Godot exporter under `40k/tools/parity/`.
- **‖** marks items with no dependency on the item before them, so they can be worked on in parallel.

### Phase 0½: Godot-side oracle work (can start now, all ‖)

| # | Work | Source | Output |
|---|---|---|---|
| 0.A | Godot fixes from D3 (a)–(d), then regenerate asym-1001 and add mirror bundles (`mirror_orks_2000_*`, `mirror_custodes_2000_*`) | `AIPlayer.gd:3106`, `UnitAbilityManager.gd:3824`, tie-break sites in §5 N9 | Bundles that replay without phantom RNG draws |
| 0.B | Extend `export_replay_bundle.gd`: (1) record AI window decisions per window: listen to the phase's `stratagem_window_closed(player, window_id, used)` plus the use payload (a proposal; not verified that it captures everything); (2) record an extended hash over the manager dumps (`mission_manager`, `secondary_missions`, `stratagem_manager`, `unit_ability_manager`, `faction_ability_manager`); (3) record the seat controllers and the settings that change rules | `BasePhase.gd:674-760` | Phase 2 can replay windows through a scripted decider; manager-state drift is caught early |
| 0.C | New exporters: `export_attack_goldens_11e.gd` (staged, auto, overwatch and melee paths); `export_compat_goldens.gd` (sort-tie orders, `round`, int division, Vector2 ops); stratagem registry and data-table dumps; offer goldens; objective-control per layout; deck-order golden; post-load hash for all 827 `.w40ksave` | see the reports' oracle sections | `[new]` oracles used below |
| 0.D | Codex-free fixtures (D4), plus a bundle generated from them | `armies/*.json` copies | The Phase 2 exit oracle |

### Phase 1: Foundation

| # | Module | Source files (lines) | Depends on | Oracles | Size |
|---|---|---|---|---|---|
| 1.1 | `engine/compat` (float32 Vector2 maths, `godotSortCustom` port of `sort_array.h`, `gdRound`, `intDiv`, `posmod`, `snapped`; rule: `Map` for any int- or numeric-string-keyed dict) | Godot core semantics; probes in ai.md §4 | — | `godot-geometry-goldens.json` (float32 cases), `[new]` compat goldens (0.C) | S |
| 1.2 ‖ | `core/constants`, `core/schema`, `core/paths` | `GameConstants.gd` 95, `StateSchema.gd` 76, `GameState.gd:16-20` | — | `test_iss002_game_constants`, `test_iss017_state_schema`, `test_iss037_schema2` | S |
| 1.3 | `core/diff` (+ `reverse`, designed fresh, see C10) | `GameState.gd:1961-2087` (copy its semantics, including the quirks in core-state R1); **not** `GameManager.apply_diff`; `RulesEngine.gd:2090` | 1.2 | `test_iss022_undo_roundtrip` (primitives), a semantics table test, `test_iss001_pipeline_mutations` → ESLint rule | S |
| 1.4 | `engine/context`, `codex/hooks` (typed, no-op; C8), `phases/state` (`phase_state` types for every field in phases.md §3), `engine/events` | design; hook site lists in stratagems R1 (~1,300 sites) and rules-engine §2.1 | 1.2 | typecheck; "no hooks registered" smoke test | S |
| 1.5 ‖ | `data/*`: CSV, stratagem loader, leader pairings, enhancements, army detachments, ability table (export), effects vocabulary (export), core stratagem defs (export), mission cards (11e), deployment zones (JSON only), terrain layouts, legacy weapon table, loadout resolver | `FactionStratagemLoader` 1,226, `LeaderPairingsLoader` 122, `EnhancementRules11e` 354, `ArmyDetachments11e` 212, `UnitAbilityManager.gd:57-2950` (dump), `EffectPrimitives.gd:1-346` (dump), `StratagemManager.gd:277-623, 5012-5135` (dump), `PrimaryMissionData11e` 641, `SecondaryMissionData` (11e deck), `DeploymentZoneData.gd:1-186`, `TerrainManager.gd:66-414`, `RulesEngine.gd:1-548`, `UnitLoadoutResolver` 845, `RulesEngine.gd:7677-8646`, `ArmyListManager` 2,068 (uninventoried) | 1.2 | `[new]` registry and data dumps (0.C); `test_ork_codex_11e_data`, `test_sm11e_codex_data`, `test_sw11e_codex_data`, `test_multi_detachment_11e`, `test_leader_pairings_378`, `test_loadout_resolution`, `test_melee_datasheet_kits` | M (~6k hand + ~4k exported) |
| 1.6 | `engine/geometry` + `engine/terrain` (measure, bases, coherency, engagement, placement/overlap/clamp ported once from 6 phase copies, polygon/clipper, LoS, cover, zones) | `Measurement` 544, `scripts/bases/*` 677, `EnhancedLineOfSight` 793, `LineOfSightManager` 429, `TerrainManager.gd:415-725, 783-1442`, `RulesEngine.gd:6607-7136`, `AttackSequence.gd:229-429`, `PhaseControllerBase.gd:154-261`, placement helpers (`DeploymentPhase.gd:193-414, 1696-1838`, Scout, Redeploy) | 1.1, 1.2, 1.5 | `godot-geometry-goldens.json` (exists), `test_iss039_engagement_range_11e`, `test_iss042_coherency_11e`, `test_iss051/052/053`, `unit/test_los_wall_blocking`, `unit/test_ruins_visibility`, `unit/test_terrain_height_los`, `unit/test_deployment_zone_polygon_guard` | M (~4.5k) |
| 1.7 | `engine/serializer` + `core/snapshot` (migrations 1.0→1.3, `_type` restore, int normalisation, auto-repair identical to Godot's (core-state R10), gzip/base64; manager sections become real state sub-trees) | `StateSerializer.gd` 1,079 (minus file IO), `GameState.gd:1471-1824` | 1.3, 1.5, 1.6 | 4 migration fixtures, `test_iss028_save_migrations`, `test_save_format_migration`, `test_save_load_audit_roundtrip`; `[new]` all 827 `.w40ksave` load + hash | M |
| 1.8 | `core/queries`, `core/history`, `core/turn-order`, `core/hooks` (turn-ending registry), `core/phase-machine`, `core/pipeline` (explicit loop `apply → hooks → completion → transition → enter`, returning one result with events; core-state R8), `core/undo`, `core/decision` / `authority` (who acts; replaces NetworkManager's list of ~55 action types) | `GameState.gd` queries (223-1276 non-codex), `PhaseManager` 642, `TurnManager` 332, `GameManager.gd:22-254, 452-531, 968-1134, 1322-1441`, `BasePhase.gd:153-311`, `NetworkManager.gd:2766-2925` | 1.3, 1.4, 1.7 | `test_iss038_turn_hooks`, `test_p2_first_turn_round_advance`, `test_roll_off_first_turn_applied`, `test_t005b_flag_reset_sync_pin`, `test_command_phase_start_once`; bundle `phase_events[].state_hash` | M |
| 1.9 | `log/action-log`, `replay/verify`, `tools/parity/replayer` | `ActionLogger.gd:389-432`, `ReplayVerifier.gd` 49 | 1.8 | `replay-bundle-asym-1001.json.gz` (first-divergence report), `test_iss021_action_replay`, `test_iss029_golden_replay` | S |

**Phase 1 exit:** the plan's exit, plus all 827 fixtures load and hash like Godot, plus the replayer steps the bundle up to the first unported action.

### Phase 2: Phases and core rules (no faction rules; hooks stay no-op)

Rules modules come first (2.1–2.8), then the phases in game order (2.9–2.15).

| # | Module | Source files (lines) | Depends on | Oracles | Size |
|---|---|---|---|---|---|
| 2.1 | Rules leaf kernels: `rules/dice` (both D3 conventions kept per call site), `weapons/{ability-registry, parse, catalog, keywords}`, `unit-abilities`, `effects` (EffectPrimitives queries; codex parts via hooks), `modifier-ledger`, `modifiers`, `modifier-stack`, `attack/sequence` + `gather`, `thresholds`, `model-stats`, `attached` | `AbilityRegistry` 292, `UnitAbilities` 61, `EffectPrimitives.gd:351-1010`, `ModifierLedger` 210, `ModifierStack` 186, `AttackSequence.gd:38-142, 432-486`, `RulesEngine.gd:653-805, 6261-6606, 7503-7676, 8647-9623, 10951-11410, 12916-13119` | 1.x | `unit/test_effect_primitives` (733), `test_iss003_ability_schema`, `test_iss047_weapon_abilities_11e`, `test_iss016_modifier_stack`, `test_modifier_provenance`, ~30 keyword GUT tests (`unit/test_lethal_hits` …) | M (~5k) |
| 2.2 | `rules/targeting`, `shootingtypes`, `validate/shoot`, shooter eligibility | `RulesEngine.gd:6046-6260, 7137-7502, 11748-12044`, `shootingtypes/*` 427 | 2.1, 1.6 | `test_iss048_shooting_types_11e`, `test_charge_target_ineligibility_reason`, `test_los_overlay_targeting_agreement`, `test_indirect_fire_band_11e` | M (~2k) |
| 2.3 ‖ | Mission core: `missions/{zones, objectives, objectiveRange, oc, control, secured, kills, vp}` (OC codex hooks no-op) | `MissionManager.gd:115-1136, 1347-1428, 3277-3315, 3541-3613`, `SecondaryMissionManager.gd:2864-3155` (zones) | 1.6, 2.1 | `test_oc_per_model_14_02` (63 ✓ run), `test_iss055_objectives_11e` (16 ✓), `test_t013_mission_manager_save_load_pin` (20 ✓), `unit/test_sticky_objectives`; `[new]` objective-control export | M (~2.5k) |
| 2.4 | Allocation and damage chain: `allocation`, `casualty-preference` (controller and settings from ctx), `fnp`, `damage`, `saves`, `mortal-wounds`, `allocation-11e`, `hazardous`, plus the **`ALLOCATE_SAVES`** engine action that replaces the dice rolled in the UI overlays | `Allocation` 399, `CasualtyPreference` 774, `RulesEngine.gd:3621-4398, 9624-9767, 11411-11747, 15610-16910`, `AllocationGroupOverlay.gd:693-1186` (rules part) | 2.1, 2.3 | `test_iss041_allocation_groups`, `test_iss045_allocation_overlay`, `test_iss046_mortal_wounds_11e`, `test_iss044_hazard_rolls`, `test_casualty_preference`, `unit/test_feel_no_pain`, `unit/test_devastating_wounds`, `test_melee_defender_allocation_11e` | M (~5k) |
| 2.5 | `transports`, `attachments`, `deadly-demise`, `transport-destruction`, `rules/destruction` (shared kill scan) | `TransportManager` 852, `TransportFactory` 175, `CharacterAttachmentManager` 311, `RulesEngine.gd:16911-17524`, `ShootingPhase.gd:294-468` ≡ `FightPhase.gd:390-558` (diff the two copies first) | 2.4 | `unit/test_deadly_demise`, `test_transport_audit_2026_07`, `test_iss058_disembark_11e` | M (~2.5k) |
| 2.6 | **One** parameterised attack pipeline (ranged staged and auto, overwatch/snap, melee with swing-back) + `attack/reroll` + `preview_attack`. Pause payloads (`hit_context`, `wound_context`, `save_data`) go into `phase_state.attack.pending` | `RulesEngine.gd:806-2161, 2162-3620, 4399-6045, 13342-15609, 17705-18400` | 2.2, 2.4, 2.5 | `[new]` 11e attack goldens over all four Godot paths (0.C), `test_iss041b_resolution_11e`, `test_iss012_attack_goldens` (only if D1 keeps 10e), `test_hover_forecast`, `test_twin_linked_pipeline`, `test_keyword_pipeline` | L (~8k Godot → ~4k TS) |
| 2.7 | Movement and fight rules: `movetypes`, `rules/movement` (unitMove, pivot; one copy replaces 3), `charge`, `fight`, `fight-sequencer` (a pure reducer over `phase_state.fight.sequencer`), `reactive-move` (generic), `battleshock`, `coherency` enforcement | `movetypes/*` 1,493, `RulesEngine.gd:12045-12915, 13120-13341`, `FightSequencer` 400, `ReactiveMove11e` 504, `AttackSequence.gd:143-228`, `PhaseManager.gd:576-642`, `MovementController.gd:167-195` (delete) | 2.1, 2.3, 2.5 | `test_iss040_move_types`, `test_iss049_charge_11e`, `test_iss050_fight_phase_11e`, `test_iss043_battleshock_11e`, `test_iss042_coherency_11e`, `unit/test_pivot_cost`, `unit/test_charge_direction_constraint`, `test_b2b_rules_standalone_check` | M (~4k) |
| 2.8 | Stratagem and ability framework: `stratagems/{registry, validate, use, apply, effects, lifecycle, windows offers}`, core stratagems (overwatch, HI, tank shock, grenade, command re-roll, epic challenge, counter-offensive, rapid ingress, insane bravery), `abilities/{unit, auras, lifecycle, faction-generic}`; then `engine/windows/{queue, followups, events}` with `WindowDecider` in ctx (scripted decider for replay, from 0.B) | `StratagemManager.gd` (11e framework ≈ 1-272, 624-2443, 3199-4946), `UnitAbilityManager.gd:2955-4509` (generic), `FactionAbilityManager.gd:216-267, 662-942, 2377-2538` (generic), `BasePhase.gd:456-1057, 1058-1329, 1330-1347` | 2.6, 2.7, 1.4 | `test_core_stratagems_11e`, `test_iss056_stratagem_per_unit`, `test_15_01_once_per_phase`, `unit/test_command_reroll_stratagem`, `unit/test_insane_bravery_stratagem`, `unit/test_grenade_stratagem`, `unit/test_go_to_ground_smokescreen`, `unit/test_unit_ability_manager`, `unit/test_aura_abilities`, `test_ai_reactive_window_guard`; `[new]` offer goldens | L (~9k incl. 3.7k export) |
| 2.9 | `phases/base` + setup phases: formations, roll-off, deployment (alternation, TITANIC skip in `phase_state`), redeployment, first-turn roll-off, scout; placement sessions **out of** GameState (Main's 6 `DEPLOYING` flips, DeploymentController's 4 writes) | `BasePhase.gd:76-455`, `FormationsPhase` 1,516, `RollOffPhase` 237, `DeploymentPhase` 1,876, `RedeploymentPhase` 690, `FirstTurnRollOffPhase` 179, `ScoutPhase` 962, `GameManager.gd:256-450`, `GameState.gd:389-994, 1122-1214` (non-codex), `Main.gd:3124-3843` (rules part) | 1.8, 2.8, 2.5 | bundle through the first COMMAND transition; `unit/test_formations_phase`, `unit/test_roll_off_phase`, `test_two_rolloffs`, `test_t012_defender_deploys_first_pin`, `test_iss067_scouts_11e`, `test_iss068_infiltrators_11e`, `unit/test_scout_moves`, `test_save_load_phase_restore` | M (~7k) |
| 2.10 | Secondary and primary missions: secondary deck (seeded; reproduce Godot's shared-stream reseed order, missions §4.2), draw, conditions, score-or-hold, interactions, VP; primary 11e evaluator, card actions; derived `actions` registry (fixes the "not re-registered on load" risk) | `SecondaryMissionManager.gd:61-2543, 2638-2863`, `MissionManager.gd:1613-2597, 2598-3276`, `scripts/rules/ActionsManager` 280 | 2.3, 2.8 | `test_secondary_deck_11e` (102 ✓), `test_primary_missions_11e` (56 ✓), `test_card_action_prompts_11e` (87 ✓), `test_secondary_interactions_11e` (53 ✓), `test_iss057_actions_11e`, `test_secondary_draw_shuffle_back_terminates`; `[new]` deck-order golden | M (~5k) |
| 2.11 | `phases/command` (entry as a system step returning diffs; battle-shock step; END_COMMAND) | `CommandPhase.gd:50-1482, 1889-2657, 2400-2627` (non-codex) | 2.9, 2.10, 2.7 | `test_command_phase_start_once`, `test_cp_grant_382`, `test_iss065_at_half_battleshock`, `unit/test_battle_shock` (915), `test_secondary_swap_draw_11e`; bundle through MOVEMENT entry | M (~2.3k) |
| 2.12 | `phases/movement` (core loop, advance + re-roll, surge, desperate escape, reserves/deep strike/rapid ingress, embark/disembark, overwatch and snap through 2.6; `call_deferred` objective recompute becomes in-action) | `MovementPhase.gd` minus the Ork/Custodes/SM areas (~7.7k of 9,398) | 2.11, 2.6, 2.7 | `test_iss040`, `test_iss060_ingress_11e`, `test_iss061_surge_fly_11e`, `test_iss064_fallback_no_double_hazard`, `test_reserve_arrival_distances_11e`, `unit/test_rapid_ingress`, `test_fire_overwatch_15_08_11e`, `unit/test_active_moves_sync`; bundle | L (~7.7k) |
| 2.13 | `phases/shooting` (select/assign/confirm, AI atomic SHOOT, sequential/staged, saves via `ALLOCATE_SAVES`, reactive stratagems, 11e actions, Firing Deck; the FAST ROLL self-dispatch becomes an explicit continuation) + `preview/shooting` | `ShootingPhase.gd` minus Ork/faction one-offs (~7.3k of 8,305), `ShootingController.gd` rules rows (leaked §2.1) | 2.12, 2.8, 2.10 | `test_shooting_sequential_pause`, `test_staged_shooting_reroll`, `test_weapon_order_cancel`, `test_iss071_firing_deck_11e`, `test_split_fire_per_model`, `test_attached_char_shoot_gate_11e`, `test_save_broadcast_reliability`; bundle | L (~7.5k) |
| 2.14 | `phases/charge` (declare with a counter in place of the `declared_at` wall clock, roll + re-rolls, move validation, overwatch, HI, tank shock) + `preview/charge`; delete `ChargeController._is_charge_successful`, `_validate_charge_position`, `_infer_11e_targets_from_moves` | `ChargePhase.gd` minus 83 codex lines | 2.12 | `test_iss049`, `test_charge_target_within_roll_11e`, `test_charge_multitarget_reachability`, `test_t004_heroic_intervention_arch`, `unit/test_heroic_intervention`, `unit/test_tank_shock`; bundle | M (~4.2k) |
| 2.15 | `phases/fight` (global pile-in, FightSequencer selection, assignment, melee saves, staged, global consolidation, sweeping advance, acrobatic escape, epic challenge, counter-offensive) + `preview/fight` | `FightPhase.gd` minus Ork 237 | 2.14 | `test_iss066_fight_phase_wiring`, `test_global_pile_in_11e`, `test_global_consolidation_11e`, `test_fight_selection_no_dupe_ff_11e`, `test_consolidate_objective_choice_11e`, `unit/test_counter_offensive`, `unit/test_epic_challenge`, `test_enemy_swing_staged_11e`; bundle | L (~6.5k) |
| 2.16 | `phases/scoring` + `core/turn-end` (END_SCORING hooks and scoring as diffs, not side effects), coherency gate, reserves destruction, game end; one winner function (delete `Main._determine_vp_winner`) | `ScoringPhase.gd:1-1048` (non-codex), `GameManager.gd:827-909`, `PhaseManager.gd:459-499, 554-615` | 2.15, 2.10 | `test_secondary_score_or_hold_11e`, `test_mp_scoring_11e`, `test_t005b`, `test_iss038`; **codex-free bundle end-to-end (D4)** | M (~2k) |

**Phase 2 exit:** the codex-free bundles (0.D) replay hash-identical end to end, and the 11e attack goldens pass. Codex bundles replay up to their first hook-dependent action, and the replayer names that action.

### Phase 3: Factions (Orks and Custodes first, decided)

| # | Module | Source files (lines) | Depends on | Oracles | Size |
|---|---|---|---|---|---|
| 3.1 | `codex/common` (merge `OrkCodexCommon` 214, `CustodesCommon` 484 and the generic part of `SWCommon`; per-codex dice adaptors keep the D3/`_d6` differences) + a generic `CodexDispatcher` (handles/validate/apply/clear/cost/offers) + the codex parts of `phase_state` (ledgers `_magna_used`, `_orb_hits`, `_machine_spirit_used`, `_reroll_one_used`, Mortis Snares baseline) | see stratagems §2.7–2.11 | Phase 2 | `test_ork_codex_framework`, `test_custodes_codex_framework` | S |
| 3.2 ‖ | **Orks**, in order: enhancements → army rules + FAM 11e Ork parts (Waaagh!, Da Boss) → `OrkAbilities11e` → `OrkDetachments11e` (AI auto-pick becomes a pending decision) → stratagems (`ork_codex/*` 4,693) → Ork code in phases (Movement ~1k: reactive moves, Krump and Run, Scatter; Shooting ~0.5k; Fight ~0.24k; Command) + RulesEngine `ork11e_*` hooks | `codex/orks/*` 6,012, `stratagems/ork_codex/*` 4,693, `FactionAbilityManager.gd:268-550, 943-1103` (11e), `RulesEngine.gd:10168-10232, 10489-10875`, `UnitAbilityManager.gd:3758-3852` (Big Booms, seeded) | 3.1 | `test_ork_army_rules_11e`, `test_ork_detachments_11e`, `test_ork_enhancements_11e`, `test_ork_abilities_11e`, `test_ork_codex_{shooting, shooting_fixes, shooting_reactive, movement, fight, other, turn_flow_fixes}`, `test_orks_is_never_beaten_swing_back_391`, 35 `ork11e_*`/`cus11e_*` save fixtures, **mirror Ork bundles** | L (~11.5k) |
| 3.3 ‖ | **Custodes**, in order: `CustodesKatah` → enhancements → detachments → abilities → stratagems (`CustodesCodex11e` + 4 groups; Unleash the Lions keeps Godot's unit-id scheme byte for byte) → Custodes code in phases (Base `cus11e_*`, Charge 83, Movement ingress window, Fight step windows) + RulesEngine `cus11e_*` hooks | `codex/custodes/*` 8,102, `RulesEngine.gd:10239-10475` | 3.1 | `test_custodes_army_rules_11e`, `test_custodes_codex_{shooting, movement, other, fight}`, `test_custodes_detachments_11e`, `test_custodes_enhancements_11e`, `test_custodes_abilities_11e`, `test_t014_custodes_invuln`, `test_custodes_lions_silent_hunters`, **mirror Custodes bundles** | M (~8.1k) |
| 3.4 | Orks vs Custodes together | — | 3.2, 3.3 | **asym-1001 bundle hash-identical end to end** (regenerated per 0.A); `asym_orks_vs_custodes_postdeploy` | — |
| 3.5 | `codex/astartes`: `SWCommon` (842, incl. Librarius and `is_sm_army`) + the rules half of `SWArmyRules11e` (Combat Doctrines; the UI at `:363-428` → Ph 5) + the `doctrineExtraSource` hook | `codex/space_wolves/SWCommon.gd`, `SWArmyRules11e.gd:1-362, 429-579` | 3.1 | `test_sm11e_army_rules`, `test_sw11e_army_rules` (doctrine parts) | S (~1.4k) |
| 3.6 | **Space Marines** (A/B/C abilities, 48 stratagems, detachments A/B, SM code in phases, `sm11e_*` hooks; `SMCodexAMovement` writes only `phase_state`) | `codex/space_marines/*` 12,215 | 3.5 | `test_sm11e_{detachments_a, detachments_b, stratagems_a, stratagems_b, abilities_a, abilities_b, abilities_c}`, `sm11e_*` fixtures, SM bundles `[new]` | L (~12.2k) |
| 3.7 | **Space Wolves** proper (abilities incl. unit splits, 12 stratagems, detachments, enhancements) | `codex/space_wolves/*` minus 3.5 (~4k) | 3.6 | `test_sw11e_{detachments, enhancements, stratagems, abilities}`, `sw11e_*` fixtures, SW bundles `[new]` | M (~4k) |

**Phase 3 exit (plan):** bundles for all four armies on all 15 maps replay hash-identical; the per-codex tests are ported.

### Work that can run in parallel

| When | Parallel tracks |
|---|---|
| Now | 0.A–0.D (Godot side); 1.1 + 1.2 + 1.5 + 1.6 (no shared files) |
| Phase 1 | 1.7 (serializer) needs only 1.3/1.5/1.6, so it can run alongside 1.8 (pipeline). |
| Phase 2 | 2.3 (mission core) ‖ 2.2 (targeting) ‖ 2.4→2.5 (allocation chain), once 2.1 lands. 2.10 (secondaries/primary) ‖ 2.9 (setup phases), once 2.8 lands. |
| Phase 3 | 3.2 Orks ‖ 3.3 Custodes after 3.1. 3.5 can start during 3.2/3.3. |
| Phase 4 prep | AI pure parts (`AIAbilityAnalyzer` 675, params/records/memory, plan validator) can start once 2.1 and the data package exist. Port them early so that 3.x can call AI scoring functions from the codex without blocking. |

---

## 5. All hidden phase-local and process state

Rule for the port:
- Anything in this section that a rule reads goes into `state` (usually `state.phase_state.*`, cleared on phase transition and written only through diffs).
- Pure caches move into `ctx` memo maps.
- Anything that holds only view state goes to the per-app UI store.

"Saved?" is what Godot does today.

### 5.1 Process-global and static (remove, or move into state or ctx)

| State | Where | Saved? | Target |
|---|---|---|---|
| `GameConstants.edition` | `GameConstants.gd:25-27`; flipped by 6+ callers (e.g. `PlanValidator.gd:588-590`) | no | `state.meta.edition` → `ctx.edition` |
| `RNGService.test_mode_seed`, `_test_seed_counter` | `RulesEngine.gd:557-558` | no | `state.meta.rng_counter` (decided; `seeds.ts`) until Phase 2 |
| `ActionsManager._definitions` (may hold Callables), `_use_counts` | `ActionsManager.gd:30-31` | no | definitions derived from `state.missions`; use counts in `state.players[p].action_uses` |
| Turn-ending hook registry, `_hook_seq`, `game_ended`, `_last_round_started` | `PhaseManager.gd:29-39` | no (`meta.game_ended` is a copy) | static registry in ctx; read `meta.game_ended`; derive or store `meta.last_round_started` |
| `_titanic_skip_turns` | `TurnManager.gd:20` | no | `phase_state.deployment.titanic_skips` |
| `action_history`, `undo_history` | `GameManager.gd:7, 1185` | no | undo stack outside state (does not survive load) |
| LoS memo, weapon-id cache, preview memo, codex script caches, OC memo, control cache (`Dictionary.hash()` key), Shooting eligibility cache (`hash()` key), ShootingController frame cache | `RulesEngine.gd:6818-6848, 8734, 17798, 10168+`; `MissionManager.gd:311-356, 734`; `ShootingPhase.gd:116-170`; `ShootingController.gd:54-56` | no | per-context memo `Map`s keyed on a state or terrain version; never serialised |
| `MoveTypes._registry`, `ShootingTypes._registry` | `MoveTypes.gd:8`, `ShootingTypes.gd:10` | — | module constants |
| `offers_suppressed` test policy | `CustodesAbilities.gd:864`, `SMAbilitiesA.gd:1497`, `SMAbilitiesB.gd:1300`, `SMAbilitiesC.gd:1187`, `SWAbilities11e.gd:1285` | — | `ctx.options` |
| SecondaryMissionManager `_rng` state | `SecondaryMissionManager.gd:59` | **no** (post-load shuffles diverge) | per-player seeded streams; PCG32 `state`/`inc` in `state.missions.secondary` until parity |
| NetworkManager `rng_seed_counter`, `game_session_id` | `NetworkManager.gd:334-335` | no | replaced by per-action `rng_seed` (Phase 6) |
| `_save_broadcast_counter` (static) + `Time.get_ticks_msec` ids | `ShootingPhase.gd:4795-4799` | no | transport concern (Phase 6) |

### 5.2 Phase-local (`state.phase_state`), from phases.md §3 plus the other reports

| Phase / owner | Fields (file:line) | Hazards |
|---|---|---|
| BasePhase (every phase) | window queue `_window_queue/_pending/_resume_method/_resume_ctx/_suppressed/_followup_pending/_last_result` (`:35-46`); events `_ev_destroyed_open/_ev_dd_held/_ev_dd_released/_ev_destroyed_by/_ev_attacks/_ev_deferred` (`:52-60`); `_cus11e_phase_end_done` (`:609`) | resume **by method name** (24 names) → registry key `{resume, ctx}`; `_ev_depth`, `_window_sync_diffs`, `_window_result_extra`, `_ev_baseline` are per-action locals |
| Formations | `player_formations`, `players_confirmed`, `current_declaring_player` (`:18-20`) | int keys → `"1"/"2"` |
| Roll-offs | `_rng`, rolls, winner, defender, complete/choice flags (RollOff `:29-35`, FirstTurn `:28-33`) | `_rng` built in `_init` ticks the test counter during the transition |
| Redeployment / Scout | `redeploy_units_*`, `active_redeploy` (`:18-21`); `scout_units_pending`, `active_scout_moves` (`:20-26`) | Vector2 staged positions; int keys |
| Command | `_units_needing_test/_tested/_auto_passed`, `_rng`, re-roll pending, `_newly_drawn_missions`, `_bss_window_opened`, **`_bss_deferred_action`** (`:36-48`) | a whole action held while a window waits |
| Movement (54 fields) | `active_moves` (`:58`, Vector2 `from/dest/original_positions`), re-roll (`:70-72`), overwatch (`:73-80`), rapid ingress (`:83-90`), snap/saves (`:96-102`), Krump and Run ×9, Scatter ×9 (incl. held `_scatter_pending_changes`), Ork 11e ×7 (`_ork11e_pending_move_changes`), `_engagement_at_phase_start`, **`_cus11e_held_ingress_action`** (`:4150`) | NetworkManager writes `active_moves` (`NetworkManager.gd:196`); held diffs and a held action |
| Shooting (39) | `active_shooter_id`, `pending/confirmed_assignments`, **`resolution_state`** (`:39`), `pending_save_data`, `pending_hazardous_weapons`, `pending_one_shot_diffs`, `_rng` (persistent across actions, `:61`), `_sts_*` incl. **`_sts_held_actions`** and `_sts_carry_diffs`, Ork/SM post-shot ×6 (`:5319-5325`), `_kill_reported_units` | persistent RNG stream → store PCG32 state; held actions |
| Charge (31) | `pending_charges` (with wall-clock `declared_at`), `failed_charge_attempts` (timestamps), re-roll ×5, overwatch ×6, Heroic Intervention ×7, Tank Shock ×3 (`tank_shock_pending_changes` holds diffs), `_sm11e_ce_opened`, `_cus11e_*` (`:40-74, 582, 1888`) | wall clock used as a key (`:599`) → declaration counter |
| Fight (43) | `sequencer_11e` (FightSequencer: `active_player, picker, step, fought, engaged_at_step_start, passed`), pile-in ×5, consolidation ×4 (int-keyed done-sets, int enums), melee saves ×3, `staged_fight_state`, Counter-Offensive / Sweeping / Acrobatic, **`_window_deferred_batch`**, `sm11e_fight_move`, `_ork11e_*`, `_cus11e_step_asked` (`:59-172, 4130, 5572`) | scenarios assert these field names (`pile_in_step_11e` 24×): keep the names |
| Scoring (13) | `_secondary_results`, `_turn_ended`, acrobatic-escape vanish ×3, end-turn redeploy ×3, coherency ×2, card action ×3 (`:25-68`) | a mid-scoring save loses the open prompt |
| Attack pause payloads | `hit_context`, `wound_context`, `save_data` (`RulesEngine.gd:989, 1033, 15672, 15900`) | must stay plain JSON → `phase_state.attack.pending` |
| Codex per-phase ledgers (statics) | `_magna_used` (`CustodesDetachments.gd:152`), `_orb_hits` (`CustodesEnhancements.gd:1092`), `_machine_spirit_used` (`SMAbilitiesA.gd:867`), `_reroll_one_used` (`SMDetachmentsA.gd:166`), Mortis Snares `_snare_settled/_state/_action_type` (`SMCodexACommand.gd:77-79`, Vector2) | global script variables today |
| Stratagem out-of-phase flags | `_out_of_phase_action_active/_player/_unit_id` (`StratagemManager.gd:253-255`) | **not saved** |
| Leaked into UI | Main's `DEPLOYING` placement sessions (6 raw writes); ChargeController `_model_origin_positions`, `_model_charge_paths`; FightController `locked_base_contact_models`, `consolidate_context_11e`; ShootingController `_pending_auto_assigns`; MovementController `pivot_cost_paid` (a second source of truth beside `move_data.pivot_cost_applied`); AllocationGroupOverlay `order`, `_current_rolls`, `_batch_seed` | become action payloads or `phase_state`; view state stays in the UI |

### 5.3 Manager state outside the hashed view (move into `state.*` so the JS hash covers it)

| Manager | Saved in a snapshot blob | Not saved |
|---|---|---|
| MissionManager | 27 keys (`get_state_for_save`, `:3548-3577`) | `objective_contested_state` (`:23`) |
| SecondaryMissionManager | `_player_state`, `_units_destroyed_this_turn`, `_objective_control_at_turn_start`, `_active_actions` | `_while_active_vp_this_window` (`:57`), `_rng` |
| StratagemManager | `_usage_history` (includes a wall-clock timestamp, `:1428`), `active_effects`, `_player_faction_stratagems` | `_gilded_champion_units_used` (`:260`, also not reset between games), out-of-phase flags |
| UnitAbilityManager | 6 maps (`:2976-3007`) | `_once_per_battle_order`, `_gilded_champion_block` (`:2993, 2998`, not reset) |
| FactionAbilityManager | 16 per-player fields (`:154-210`) | — (but `load_state` writes flags in place, `:2578-2600`) |
| TerrainManager | `board.terrain_layout` (pieces re-derived) | `layout_objectives` re-read from data |
| AI (Phase 4) | `ai_turn_history` only | ~60 AIDecisionMaker statics (some survive load: `_army_archetype_cache`, `_plan_released_earmarks`, `_rollout_overrides`) and AIPlayer retry/skip lists → `AiMemory` with `resetOnLoad()` (ai.md §3) |

Direct writes that bypass diffs and must become diffs:
- `split_unit_at_deployment`, `record_bonus_cp_gained`, `set_active_player` (10 callers: TurnManager, Formations, Scout, Redeployment), `set_phase`
- primary VP (`MissionManager.gd:3303-3304`), `meta.mission_type` and `board.objectives` (`:208, 249`), `meta.dispositions_11e` (`:1635`)
- the Beacon and Marked for Death flags (`SecondaryMissionManager.gd:2191-2235, 2593-2637`)
- ~150 in-place flag writes (FAM ~72, StratagemManager ~71)
- `queue_careen_move` (`RulesEngine.gd:16911-16921`), lazy loadout stamping (`:7741-7750`), the in-place `board` mutation in attack code (H8)
- NetworkManager `state.players` (`:300`)
- the 79 `apply_state_changes` calls inside phases, which apply diffs mid-action

---

## 6. All nondeterminism sources (these block replay parity)

"In asym-1001?" says whether the source can affect the existing benchmark bundle. That bundle was played AI vs AI, in test-seed mode, with the Main scene loaded.

| # | Source | Evidence | In asym-1001? | Fix |
|---|---|---|---|---|
| N1 | **One shared test-seed counter**: every `RNGService` gets `hash([seed, ++counter])`, including RNGs built in phase constructors during transitions (`CommandPhase._init :52`, RollOff, FirstTurn, the Shooting field initializer `:61`) | `RulesEngine.gd:565-568` | yes (deterministic; order is the contract) | Mirror the counter exactly (`seeds.ts`); compare `rng_test_counter_after` per action as the earliest divergence signal |
| N2 | Unseeded outside test mode: actions without `rng_seed` → `randi()`; `make_rng` → `randomize()`; the global `randi()` also feeds `generate_game_id` and the replay id | `RulesEngine.gd:603-634`, `GameState.gd:213-221`, `ReplayManager.gd:621-626` | no | Per-action seeds assigned at action creation (Phase 2) |
| N3 | **Never seeded**: Big Booms (raw `randomize()`); codex `_d6`/`roll_dice` fallbacks to the global `randi_range` (`CustodesCommon.gd:364`, `SWCommon.gd:368`, `OrkAbilities11e.gd:356`, `OrkCodexMovement.gd:730`); `CustodesDetachments._d6` returns 1 with no RNG (`:282`) | `UnitAbilityManager.gd:3824-3828` | Big Booms: not triggered (C12); fallbacks: unknown | D3(b); JS always injects an RNG |
| N4 | Seeds from a source other than the action: `NetworkManager.get_next_rng_seed` (Movement `:1376, 3628, 5003, 6926`); Psychic Veil `RNGService.new(-1)` (`CommandPhase.gd:2662`) | phases §4.5 | yes, via the N1 counter | Same as N1 now; per-action seeds later |
| N5 | Same seed used for several RNG objects in one action (correlated dice): `rs_seed`, `ps_seed`, `pas_seed`, FNP `ctx.rng_seed` | `ShootingPhase.gd:1878/1962, 3073/3125, 7180/7346, 3451` | only for seeded actions | Reproduce as is |
| N6 | RNG streams that persist between actions: Shooting `_rng` (Throat Slittas `:6990`, Swift as the Eagle `:8244`), Command/RollOff `_rng` fallbacks | phases §4.3 | possible | Store PCG32 state in `phase_state` |
| N7 | Dice order is a contract: identical-attack gathering, re-roll before modifier, two D3 conventions (`(d6-1)/2+1` and `ceil(d6/2)` vs `randi_range(1,3)`), swing-back draws, Try Dat Button! rolling on **selection** | `RulesEngine.gd:836-857, 690-712, 13012, 10744, 13463`; `FactionAbilityManager.gd:1042-1092` | yes | Port statement for statement; refactor only behind goldens |
| N8 | **AI RNG**: seeded by `set_ai_seed`; a UI side effect draws from it only when a BoardRoot exists | `AIPlayer.gd:3106`, `AIDecisionMaker.gd:2309-2325` | **yes** (benchmark runs the Main scene) | D3(a) and regenerate, or emulate the phantom draw |
| N9 | **Unstable `sort_custom`** (Godot introsort; JS sort is stable) with ties: `CasualtyPreference.gd:146-162`, `RulesEngine.gd:1543, 6665, 8016`, `ReactiveMove11e.gd:358, 403`, `ConsolidationMove.gd:248`, `MissionManager.gd:1716`, `SecondaryMissionManager.gd:2305, 2416`, `ScoringPhase.gd:700`, `ShootingController._pick_closest_n`, 37 AI sites, 45 in the stratagem layer | ai.md probe (ties reordered) | yes | `godotSortCustom` port (1.1) **and** explicit tie-breaks in Godot before the freeze (D3d) |
| N10 | Dictionary order: GDScript is insertion-ordered for all key types; JS moves integer-like keys first. Affects int-keyed phase dicts, model-index keys, `kills_per_round` (mixed `"3"` / `"_3_counted"`), `get_weapon_profile` first match (`RulesEngine.gd:8786`), `_get_base_param_value` first-player bug (`AIDecisionMaker.gd:1518`), first-max/first-min picks in controllers | ai.md probe `[2,1,"10","9"]` | yes | `Map` for numeric keys; keep Godot insertion order for units |
| N11 | **float32 `Vector2`** and `Geometry2D`; JS `cos`/`sin` vs C; knife-edge tolerances (1"/2" ± 0.05, base contact 0.1", 0.5 px overlap, 0.5" emergency-disembark grid with `is_equal_approx`) | probe + bundle positions | yes | `fround` geometry (1.1/1.6); a statistical fallback for edge cases |
| N12 | Number semantics: `round` half away from zero, integer division, `%` sign, `snapped`; int vs float typing (`float(roll)` in diffs) | ai.md §4.7, stratagems N11 | yes | `gdRound`/`intDiv`; canonical numbers in the hash (exists) |
| N13 | Wall clock: `declared_at` used as a dedupe key (`ChargePhase.gd:538, 599`), `failed_charge_attempts`, stratagem usage timestamps, every action/result stamp (`BasePhase.gd:419, 433`), `meta.created_at`, the bench 90 s stall cut-off | phases §4.6 | stamps are excluded from the hash; the stall cut-off can truncate games | Counters; no clock in the engine (rule 2.3.4) |
| N14 | **Frame deferral** after the action is recorded: objective recompute (`MovementPhase.gd:3765-3821, 4832`; `ChargePhase.gd:1497`), auto-complete of Formations/Redeploy/Scout, embark prompt, FAST ROLL self-dispatched `CONTINUE_SEQUENCE` (`ShootingPhase.gd:4312, 7617`), AIPlayer `call_deferred` reactive handlers | phases §4.7, ai.md §2.2 | yes (MissionManager state changes after the hash is taken) | Do it inside the action, or as explicit queued system steps |
| N15 | **Config-dependent flow**: AI vs human (`is_ai_player` at ~20 sites: scoring offers, auto-picks, coherency gate, CasualtyPreference), networked/host, tutorial, `DebugManager`, `SettingsService.unit_skips_collision` (15 sites), the auto-allocate setting, edition, "autoload present → different predicate" fallbacks (`RulesEngine.gd:10059, 11007`; `AttackSequence.gd:305`), platform caps (web vs desktop history, action ring, decision-record ring) | phases §4.8, rules §4.7 | yes (both seats AI) | `state.meta.players[p].controller` + `ctx.settings`; the bundle header records them (0.B) |
| N16 | **AI decisions inside actions**: window stratagems (`BasePhase.gd:695, 711`; confirmed by reading: no action is recorded, only `record_window_stratagem_use`), disembark positions (`MovementPhase.gd:6629`), reactive move (`:6443`), melee auto-assign (`FightPhase.gd:2489-2727`) | — | yes | `ctx.decider`; a scripted decider fed from recorded decisions (0.B) in Phase 2; the real AI in Phase 4 |
| N17 | Lazy loadout stamping inside queries (the hash changes after the first query) | `RulesEngine.gd:7741-7750` | yes | Normalise at load in both engines before export. **Deferred to the freeze** (C1, 2026-12-22): a Godot fix changes every recorded hash from the initial state on (measured; `.llm/godot-defects-copied.md` C1 section); until then `src/replay/godot-ui-effects.ts` reproduces the stamping |
| N18 | Secondary deck: one RNG shared by both players, reseeded per player set-up; P2's stream feeds later shuffles for both; state not saved | `SecondaryMissionManager.gd:59-115, 257, 540-548`; `CommandPhase.gd:118, 121` | yes (seeded 1001) | Reproduce the order for parity, then move to per-player streams |
| N19 | **Defender dice rolled in UI overlays** (human games only); the phases trust the client's `summary.diffs` | `AllocationGroupOverlay.gd:693-779`, `ShootingPhase.gd:3429-3431, 7112`, `FightPhase.gd:2269-2270`, `MovementPhase.gd:6284` | no (AI resolves saves inside SHOOT; no `APPLY_SAVES` in the bundle) | `ALLOCATE_SAVES` engine action (2.4) |
| N20 | Godot `hash()` / `Dictionary.hash()` as cache keys | `ShootingPhase.gd:136-170`, `MissionManager.gd:337-355` | no (cache only) | Drop |

---

## 7. Top 10 risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | **Bit parity needs more than PCG32**: float32 Vector2, Godot's unstable introsort, insertion-ordered int-keyed dicts, round-half-away, dice-order contracts (N7, N9–N12) | Every bundle diverges at the first tie or geometry knife edge, which makes the oracles useless | `engine/compat` first (1.1) with its own goldens; tie-breaks in Godot before the freeze (D3d); allow a statistical fallback per plan §3 for geometry edge cases |
| 2 | **State changes outside action results** (§5.3): phase-entry side effects, END_SCORING hooks, codex transition hooks, ~150 in-place flag writes, `call_deferred` recompute, and a hash that ignores manager state | Divergence shows up actions later as an unrelated flag or VP difference | Extended-hash exporter (0.B); TS returns all of these as diffs from explicit system steps; manager state becomes `state.*` |
| 3 | **Phase-local state is not saved anywhere** (§5.2): held actions, resume-by-name, FightSequencer, attack pause payloads, persistent RNG streams | Mid-phase saves, reconnects and what-if branches from mid-phase states break | `phase_state` types in 1.4; one mid-phase save round-trip test per phase; keep Godot's field names so scenario assertions map 1:1 |
| 4 | **The faction layer is woven into the core** (~1,300 hook sites; ~180 codex references in one 1,647-line function) | Phase 2 cannot run without faction rules, and Phase 3 touches every phase file again | One typed `codex/hooks` (C8) in Phase 1; every Godot hook site becomes `ctx.hooks.*` during Phase 2; codex-free fixtures for the exit (D4) |
| 5 | **The engine calls the AI**, and AI vs human changes the rules flow (N15, N16) | Phase 2 parity would wait for the Phase 4 AI port | `ctx.decider` plus recorded decisions in bundles (0.B); controllers in state |
| 6 | **Four drifted copies of the attack pipeline** (~5.8k lines) | Porting one changes another's semantics; porting all four quadruples the work | One parameterised pipeline checked against all four Godot paths with the 11e goldens (0.C); list the places where Godot itself differs as known bugs |
| 7 | **Oracle coverage gaps**: only one bundle (Orks vs Custodes, one map, one seed); 10e-only attack goldens; scenarios are almost all `execute_script`/UI steps; rollout signatures recorded by old builds; no geometry inventory | "Parity" claims rest on thin evidence | 0.A–0.D before Phase 2; bundles across armies × 15 maps × seeds; regenerate rollout signatures at the freeze |
| 8 | **Data and terrain disagree with the web app** (D7): two terrain geometries, card data 1.0.19 vs 1.4.5, 21 approximate primary rules | A ported engine matches Godot but disagrees with the calc the user trusts | Diff both pairs now; correct Godot before the freeze and regenerate the oracles |
| 9 | **Units and representation** (px and int enums vs plan rule 2.3.1) | Early conversion breaks every hash; late conversion is a migration | D2: px and ints canonical until the freeze, plus views; one migration with a tolerance oracle afterwards |
| 10 | **Godot code that may already be wrong** and would be ported faithfully: undo captures post-state (C10); the aircraft return is unreachable (C11); mission actions are not re-registered on load (missions R9); `_get_base_param_value` reads the first player's profile (ai.md); `_army_archetype_cache` survives load; Big Booms is unseeded | Parity locks in bugs, or fixing them breaks parity | Keep a "known Godot divergences" list beside the replayer. Fix in Godot before the freeze where cheap (each needs a Godot run to confirm: none of these were run), otherwise port as is and fix JS-first after Phase 4 |

---

## 8. What was verified for this synthesis

**Read in the code:**
- `RulesEngine.gd:545-653` (RNG factories)
- `GameManager.gd:20-70, 968-1000, 1095-1134`
- `PhaseManager.gd:99-110, 334-402`
- `TurnManager.gd:72-90`
- `BasePhase.gd:230-250, 674-740`
- `NetworkManager.gd:3340-3400`
- `ActionLogger.gd:405-432`
- `export_replay_bundle.gd:120-330`
- the Big Booms, Psychic Veil, AIPlayer visual and Charge `declared_at` sites

**Measured:**
- `wc -l` of the uninventoried files (§1.1)
- `ls armies/`, giving 17 lists across 4 factions
- grep for the SM → SWCommon preload (12 of 12 files)
- grep for `"op": "add"` in autoloads/phases/scripts (none)

**Opened the bundle:** 876 actions, 0 payload seeds, px float32 positions, int enums, no supa-kannon shots, no `APPLY_SAVES`.

**Not run:** nothing was run in Godot for this synthesis. The test pass counts marked ✓ come from missions.md, which ran them. Statements marked "probably" or "not run" in §2 and §7 still need a Godot run.
