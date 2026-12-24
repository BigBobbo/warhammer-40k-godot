<!-- Z2: a row for .llm/web-deviations.md (on the Z4 branch); fold it in at the merge. -->

## Charge targets: a tap adds (touch)

| Behaviour | Godot | Web on a phone / tablet | Why | Tested by |
|---|---|---|---|---|
| Picking charge targets | A plain click (row or board) picks that target **alone**; Ctrl / Cmd / Shift + click adds or removes one (ChargeController `_try_click_select_target`, `select_target_by_id`). | Desktop: the same. **Touch: every tap adds or removes** (a board tap on an enemy, or a tap on its row), as before. The Step 2 line says "tap more to add them". | A touch has no modifier key, so a single-pick tap would make a multi-charge impossible on a phone. | board e2e "row 35" (desktop: single pick, Ctrl adds, a plain row click picks alone; phone: a tap adds, a second tap removes) |
