# Patches for other sessions' files

Each patch is for its owner to apply. They are kept here so they are not only in messages.

| Patch | Owner / file | Base | Notes |
|---|---|---|---|
| y3-rebuild-prev-phase-replay.patch | Y3: web/packages/engine/src/replay/segments.ts | claude/w40k-y3-movement 549474ea0 (applies unchanged on cfe46b41f / 6780cf64b; first made on b5572332a) | rebuildLeavingPhaseState first rebuilds the leaving phase by completing the phase before it from Godot's state before the entry step, with that segment's context (rebuildByCompletion). Falls back to the previous body (rebuildFromAfterEntry). Fixes A, the 2.0.0 unrecorded Heroic Intervention completion that ends CHARGE, and B, the FIGHT-entry RNG counter one short. Y3's 6780cf64 fixed the SHIELD OF HONOUR double independently. |
| y3-scenario-pins-cus11e-ported.patch | owner of web/packages/engine/test/fixtures/scenarios (Y3 branch) | claude/w40k-y3-movement 549474ea0 | Needs Z3's acefb09c3 (the Custodes phase_end window) and 340d47541 (offersSuppressed) in the tree. Deletes 3 expected-fail entries that then pass: cus11e_superhuman_focus_emperors_chosen, cus11e_superhuman_focus_guardians and cus11e_psy_chaff_volley. Removes their REPORT.md rows and changes the results from pass 430 / fail 5 to 433 / 2. scenarios-engine: 440 pass, 0 fail (measured on cfe46b41 + both commits). |
