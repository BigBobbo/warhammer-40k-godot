# Stratagem, window and ability framework (checklist item 2.8)

| Module | Godot source | What |
|---|---|---|
| `stratagems/registry.ts` | `StratagemManager.gd` 1-272, 624-863, 1552-1632, 4931-5011 | Derived registry (core dump + the factions' rows, memoised on `state.factions`), `state.stratagem_manager` (usage history, active effects, faction id lists) read + written as diffs, `_resolve_core_id`, window texts |
| `stratagems/validate.ts` | `can_use_stratagem` 951-1208, `_check_usage_restriction`, cost hooks, `fire_overwatch_shooter_reason_11e` | 11e validation: edition gates, ownership, windows, CP (+ codex discount hook sites, Lord of Deceit), 15.01 once per phase / per unit (Attached unit = one unit), out-of-phase, battle-shock, FIRE OVERWATCH target + snap target, codex `validate` or the CSV target conditions, turn / phase |
| `stratagems/use.ts` | `use_stratagem` 1310-1550 | CP, usage record (no wall-clock `timestamp`), STRATAGEM_USED phase-log entry, effects, active effect, `stratagem_used` event, follow-up |
| `stratagems/apply.ts` | `_apply_stratagem_effects`, `_clear_stratagem_flags` | Codex dispatch, 11e core branch, EffectPrimitives path, invuln source, sticky objective, remove battle-shock; clears as `remove` diffs |
| `stratagems/effects.ts` | 1773-1882 | Active effects, expiry (`on_phase_start/end`, `on_turn_start`, `on_battle_round_start`), out-of-phase flags (`state.phase_state.stratagem`), `reset_for_new_game` |
| `stratagems/offers.ts` | `get_window_offers`, `get_all_window_offers`, reactive / proactive lists | The offers the window queue and the AI read |
| `stratagems/core/*.ts` | 3199-4930 | FIRE OVERWATCH rows, HEROIC INTERVENTION (11e + per-charge), COUNTEROFFENSIVE, EPIC CHALLENGE, TANK SHOCK, GRENADE / EXPLOSIVES, COMMAND RE-ROLL |
| `stratagems/deps.ts` | — | Rules queries of not-yet-ported items, injected as `ctx.stratagemRules` (Godot names) |
| `engine/windows/*` | `BasePhase.gd` 456-1347 | Window queue, AI decisions (`ctx.windowDecider`), pending human windows, use / decline actions, resume by Godot method name, follow-ups, event windows, `withStratagemWindows` handler wrapper, `ScriptedWindowDecider` (bundle `ai_window_decisions`) |
| `abilities/unit.ts` | `UnitAbilityManager.gd` 2955-4509 (generic) | Ability flags at the start of Shooting / Charge / Fight, Movement eligibility, ledgers, queries. `state.unit_ability_manager` + `state.unit_ability_ledgers` |
| `abilities/faction.ts` | `FactionAbilityManager.gd` 216-267, 662-942, 2377-2538 (generic) | Ability / detachment detection, forced battle-shock test, 11e Command-phase start |

## Oracles

- `test/stratagem-offer-goldens.test.ts` — `40k/tools/parity/export_stratagem_offer_goldens.gd` over every committed replay bundle (+ the codex-free bundle `test/fixtures/replay/cf_g01…`; g02 / g06 / g08 are read from `replay-extra/`): validation matrix (every core id and faction id × every own unit), window offers (every window, both players, every phase event; the recorded window at every AI decision), core eligibility lists; generated cases (CP, limits, phases, use / expiry op scripts). Exact. Codex rows and codex offers (Phase 3) are excluded and counted.
- `test/windows.test.ts` — the framework through the pipeline, and every recorded AI window with a core offer reopening with the same offers and the scripted decision.
- `test/ability-goldens.test.ts` — `export_ability_goldens.gd`.
- `test/stratagems-godot-ports.test.ts`, `test/abilities-godot-ports.test.ts` — the Godot tests of the 2.8 row (11e parts).

Facts: the offer goldens inject Godot's answers for `is_unit_engaged`, `snap_shooting_targets_11e`, the ranged-weapon check and the codex hooks `blocks_fire_overwatch` / `snap_shooting_block_reason`. When 2.2 lands, run the same goldens with the real ports instead.

## Not ported here (named continuations / unported)

Resolution owned by unported items throws `UnportedRuleError` (`engine/windows/followups.ts` `UNPORTED_CONTINUATIONS`, `stratagems/deps.ts`):

| Continuation | Item | Godot |
|---|---|---|
| `snap_shooting` | 2.6 / 2.12 | FIRE OVERWATCH follow-up: `MovementPhase._execute_window_followup` → snap shooting |
| `heroic_intervention_move` | 2.14 | ChargePhase USE_HEROIC_INTERVENTION charge roll + move |
| `rapid_ingress_move` | 2.12 | MovementPhase rapid ingress arrival |
| `explosives_resolution` | 2.4 | `RulesEngine.resolve_explosives_11e` |
| `crushing_impact_resolution` | 2.4 | `RulesEngine.resolve_crushing_impact_11e` (+ GODOT DEFECT D-STRAT-3) |
| `tank_shock_mortal_wounds` | 2.4 | `RulesEngine.apply_mortal_wounds` (TANK SHOCK, GRENADE) |
| — | 2.5 | `RulesEngine.resolve_deadly_demise` (event windows' held Deadly Demise) |
| — | 4 | `AIDecisionMaker.decide_window_stratagem` (an AI seat with no `ctx.windowDecider`) |
| — | 2.2 | engagement, snap targets, LoS, ranged-weapon check (`ctx.stratagemRules`) |

10e-only paths (plan §10.1): the name-keyed handlers of `_apply_stratagem_effects` / `_clear_stratagem_flags` and the Ork detachment sweep throw; the 10e FactionAbilityManager paths throw only when their state is present.

## Notes for Phase 3 (codex hooks)

- Several Godot codex functions share one hook name across modules and call sites (`stratagem_cp_discount`, `stratagem_override`, `record_cp_discount`, `window_offers` for detachment rules / datasheet abilities / ka'tah). Each site calls the hook once with that site's arguments; an implementation must answer only for its own module's call (e.g. check its arguments), or the hook must be split.
- A `custom:<codex>` marker row with no dispatcher registered counts as a codex row (`isCodexMarkerRow`): neutral hooks, never the generic faction-row path.
- The codex `apply` hook is `concat`, which would drop a dispatcher's `{diffs, followup}` result: `apply.ts` reads the raw per-codex results instead (`CodexHooks.results`; Ork follow-ups, session Z2).

## Differences from Godot (on purpose)

- Manager state is in `state` and written by diffs (Godot mutated members in place); out-of-phase flags and the two UAM fields Godot never saved are in state too (outside both hashes).
- `withStratagemWindows` applies the phase's result changes itself (the event flush must see them); the MORTIS SNARES core hook therefore runs after the flush (codex only). AI window diffs are applied once (Godot re-recorded them in the result).
- `_ev_baseline` is a per-action local (see `engine/windows/events.ts`).
