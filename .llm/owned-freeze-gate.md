# owned() freeze gate (C1, perf M3)

`core/diff.ts owned(v)` stores a producer's fresh value without the applier's copy;
the value is then also the change record's object, so nothing may write it in place
(appliers copy on write; see the header of the owned-values section in diff.ts).

## Running the gate

    cd web/packages/engine && W40K_OWNED_FREEZE=1 node --test "test/**/*.test.ts"
    cd web/packages/whatif && W40K_OWNED_FREEZE=1 node scripts/bench-game.ts --root orks-vs-custodes --seeds 11,12,13
    cd web/packages/whatif && W40K_OWNED_FREEZE=1 node scripts/bench-game.ts --root ironhands-vs-wolves --seeds 11,12,13

In this mode owned values are deep-frozen when stored: a direct (non-applier) write
into one throws a TypeError at the writer. Engine code must have none; a producer that
marks a value owned must keep the gate green.

## Expected harness writes (not engine writers)

Godot-port tests that write MissionManager / SecondaryMissionManager state directly
between engine calls, as the GDScript tests do through the autoloads. They pass in
normal mode; under the freeze gate they throw at the test line. Owner: Y1 (rewrite the
pokes as state writes through the appliers, or re-read the dump, when convenient).

| test | line | write |
|---|---|---|
| test/card-action-prompts-11e.test.ts | 159 | `pst().card_action_resolved_this_turn = false` (mission_manager.primary_state_11e) |
| test/primary-missions-11e.test.ts | 178 | `mgr.mm.control_at_turn_start['1'] = []` (mission_manager) |
| test/secondary-score.test.ts | 179 | `gs.secondary_missions.player_state['1'].mode = 'fixed'` |

Any other freeze-mode failure is a real in-place writer: fix the writer (replace by key
through the appliers), never the gate.
