<!-- Z2: a row for .llm/web-deviations.md (on the Z4 branch); fold it in at the merge. -->

## Charge targets: a tap adds (touch)

| Behaviour | Godot | Web on a phone / tablet | Why | Tested by |
|---|---|---|---|---|
| Picking charge targets | A plain click (row or board) picks that target **alone**; Ctrl / Cmd / Shift + click adds or removes one (ChargeController `_try_click_select_target`, `select_target_by_id`). | Desktop: the same. **Touch: every tap adds or removes** (a board tap on an enemy, or a tap on its row), as before. The Step 2 line says "tap more to add them". | A touch has no modifier key, so a single-pick tap would make a multi-charge impossible on a phone. | board e2e "row 35" (desktop: single pick, Ctrl adds, a plain row click picks alone; phone: a tap adds, a second tap removes) |

## Squad colour / label (row 68)

| Behaviour | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Token look in the letter style | Ring colour mode (the default): a neutral base, the squad's colour as an inner band (FactionRing), a thin teal / magenta player-slot ring on the rim (SlotRing). | The squad-colour band is drawn (same geometry: mid 0.74 r, max(3.5, 0.18 r) wide); the base keeps the web board's player-colour fill and stroke instead of the neutral base + slot ring. | The player-colour fill already marks the side on the web board; changing every token's base is a separate look change for the whole board (the Calc's output is frozen). | board e2e "row 68" (ring = squad colour), unit-visuals.test.ts |
| Change Color / Change Label | Right-click menu (desktop). | Desktop: the same. **Touch: no right-click, so no menu** (the unit card still shows the stats). | A long-press is the single-model drag on touch. | board e2e "row 68" (desktop) |
