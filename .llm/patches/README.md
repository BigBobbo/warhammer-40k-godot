# Patches for other sessions' files

Each patch is for its owner to apply. They are kept here so they are not only in messages.

| Patch | Owner / file | Base | Notes |
|---|---|---|---|
| y3-rebuild-prev-phase-replay.patch | Y3: web/packages/engine/src/replay/segments.ts | claude/w40k-y3-movement 549474ea0 (applies unchanged on cfe46b41f / 6780cf64b; first made on b5572332a) | rebuildLeavingPhaseState first rebuilds the leaving phase by completing the phase before it from Godot's state before the entry step, with that segment's context (rebuildByCompletion). Falls back to the previous body (rebuildFromAfterEntry). Fixes A, the 2.0.0 unrecorded Heroic Intervention completion that ends CHARGE, and B, the FIGHT-entry RNG counter one short. Y3's 6780cf64 fixed the SHIELD OF HONOUR double independently. |
