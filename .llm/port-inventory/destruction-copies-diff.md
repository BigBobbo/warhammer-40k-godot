# Shared kill scan: ShootingPhase vs FightPhase copies (checklist 2.5)

Diff of the two copies of the kill scan + destruction cascade, done before the
port (port-inventory README §4 item 2.5: "diff the two copies first"). Source
commit c587b39. The damage parts (Deadly Demise, transport destruction,
emergency disembark casualties) are **not** ported yet: they wait for item 2.4
(allocation/damage). This file is the input for that port.

## Ranges compared

| Function | ShootingPhase.gd | FightPhase.gd |
|---|---|---|
| `_window_attacking_unit_id` | 294-295 | 390-391 (after `execute_action`, 376-388) |
| `_check_kill_diffs` | 297-357 | 393-449 |
| `_resolve_transport_destroyed_if_applicable` (P3-32, TransportManager path) | 359-388 | 451-477 |
| `_resolve_transport_destruction_if_applicable` (P1-60, RulesEngine path) | 390-424 | 479-512 |
| `_phase_resolves_deadly_demise` | 428-429 | 516-517 |
| `_resolve_deadly_demise_if_applicable` | 431-467 | 519-557 |
| `execute_action` kill hook | 279-290 | 376-388 |
| `_kill_reported_units.clear()` on phase enter | 227 | 212 |
| Extra callers of `_check_kill_diffs` | — | 256 (`_on_phase_exit`, Fight On Death removal), 5489 (`_run_end_of_fight_triggers`) |

## Behavioural differences (everything else is identical statement for statement)

| # | Where | Shooting | Fight | Port decision |
|---|---|---|---|---|
| D1 | `_check_kill_diffs`, once-per-phase guard | `if not all_dead: _kill_reported_units.erase(unit_id)` then `elif` already reported → skip. A unit that is alive again (returned to the battlefield) is **un-reported** and can be reported (kill credit, DD, transport) a second time. | Only `if all_dead and reported → continue`. A unit that came back alive stays reported: a second destruction in the same phase is **not** credited, no second DD roll. | One function with a `forgetRevived: boolean` parameter (true for Shooting, false for Fight) — parity first (plan §10.3). List as a candidate rules defect: the rules have no "once per phase" limit on destruction. |
| D2 | `_check_kill_diffs`, skip log | `DebugLogger.info("ShootingPhase: kill of … already processed this phase — skipping repeat …")` | no log | Logger only; no state effect. |
| D3 | `_resolve_deadly_demise_if_applicable` | applies `dd_result.diffs` as is | calls `_ork11e_fod_intercept(diffs)` first (Codex: Orks 11e **Fight On Death**: models destroyed by the DD mortal wounds roll to stay; mutates `diffs` in place and records pending FOD state) | Codex hook site (`_ork11e_fod_intercept` lives in FightPhase, not in the codex registry yet). Port as a hook call that only the fight caller makes (or a `phase` argument). |
| D4 | name used in log text (3 places: transport destroyed, transport destruction, DD) | `meta.display_name`, falling back to `meta.name`, then the id | `meta.name`, then the id | `log_phase_message` text only (phase log, not state). Keep per-phase if the phase log is ever compared; otherwise unify. |
| D5 | DebugLogger prefix | `ShootingPhase:` | `FightPhase:` | Logger only. |
| D6 | `_window_attacking_unit_id` | `active_shooter_id` | `active_fighter_id` | Parameter (the attacking unit id of the phase). |
| D7 | Extra kill-scan entry points | — | FOD removal at phase exit (256) and at the end-of-fight triggers (5489) run `_check_kill_diffs` on their own diffs | Callers, not part of the shared function. |

Comments differ in many places (no effect).

## Shared structure (both copies), for the port

`_check_kill_diffs(changes)`:
1. Collect unit ids from `set` diffs whose path ends with `.alive` and value is `false` (`path.split(".")`, `parts[0] == "units"`, id = `parts[1]`), deduplicated in **first-seen order** (Dictionary as a set).
2. For each id, in that order:
   - `SecondaryMissionManager.check_and_report_unit_destroyed(unit_id)` — called for every id, **before** the all-dead check and before the once-per-phase guard (it has its own guard).
   - If `MissionManager` exists and the unit exists: `all_dead` over `models[*].alive` (missing `alive` = true). Guard (D1). If `all_dead`: mark reported; `destroyed_by` = the owner's opponent (`2 if owner == 1 else 1` for owners 1/2, else `get_current_player()`); `MissionManager.record_unit_destroyed(destroyed_by)`; AI kill/loss counters (AIPlayer, not state: Phase 4); then in this order:
     1. `_resolve_transport_destruction_if_applicable` — 11e path: `RulesEngine.resolve_transport_destruction(id, GameState.state)` (RulesEngine.gd:17062), applies `all_diffs`, logs per unit, recurses into `_check_kill_diffs(all_diffs)`. Gate: `TransportManager.is_transport_with_embarked_units` (non-empty `transport_data.embarked_units`).
     2. `_resolve_deadly_demise_if_applicable` — held while a `unit_destroyed` stratagem window is open (`_window_hold_deadly_demise`); else UnitAbilityManager `has_deadly_demise` / `get_deadly_demise_value`, `RulesEngine.resolve_deadly_demise`, apply diffs, recurse.
     3. `_resolve_transport_destroyed_if_applicable` — legacy P3-32 path: `TransportManager.resolve_transport_destroyed` (TransportManager.gd:517). Gate: `TransportManager.is_transport_with_embarked`. Step 1 runs under the same condition (non-empty `embarked_units`) and then always appends `transport_data.embarked_units = []` (RulesEngine.gd:17256-17259) to `all_diffs`, which it applies; so this gate is false after step 1 and the legacy path is dead code whenever the TransportManager autoload exists (step 1 returns early only when `get_node_or_null("/root/TransportManager")` is null, and step 3 would then fail on the same global). Drop it in the port; note it in the port's comment.
3. Every apply in the cascade goes through `PhaseManager.apply_state_changes` **mid-action** (port-inventory §5.3 "79 apply_state_changes calls inside phases"): the diffs are applied immediately, not returned in the action result. Step 2 of `execute_action` then opens the stratagem windows for what the cascade destroyed (`_window_events_flush`, only at `_ev_depth == 0`).

Recursion: each resolver calls `_check_kill_diffs` on its own diffs, so a unit destroyed by an emergency disembark or a DD explosion runs the whole cascade again (depth first, inside the outer loop). The once-per-phase set prevents double processing of the same unit.

## Not covered here

- `RulesEngine.resolve_transport_destruction` / `_emergency_disembark_placements` / `_emergency_disembark_candidates` (RulesEngine.gd:17062-17524) and `resolve_deadly_demise` (16924): damage chain, item 2.4/2.5 damage half.
- `TransportManager.resolve_transport_destroyed` (TransportManager.gd:517-714): damage (hazard casualties via CasualtyPreference / Allocation.apply_mortal_wounds_11e) — not ported in `src/rules/transports.ts`; its pure placement helpers (`_get_transport_center`, `_get_transport_bounding_radius_px`) are.
