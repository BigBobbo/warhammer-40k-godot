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

## Strict

No expected failures: the engine suite passes in full under W40K_OWNED_FREEZE=1.
(The Godot-port tests that used to poke MissionManager / SecondaryMissionManager
state in place now write through the strict-op applier, Y1 f3d0ed66d.)
Any freeze-mode failure is a real in-place writer: fix the writer (write through the
appliers: applyChanges / applyStrictOps / tx.apply), never the gate.

Do NOT fix a poke with a hand-made spread of the stored container
(`state.x = { ...state.x, k: v }`): the copy drops the owned value's copy-on-write mark,
so its frozen children sit under an unmarked parent and the NEXT applier write below
them throws (normal mode: it would write the change record's own object in place).
Only the appliers copy on write correctly (C1, checkpoint-11 new-game-mission poke).
