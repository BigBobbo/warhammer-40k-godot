# Z4-6: `orks` preset can't confirm Battle Formations (Ghazghkull must be Warlord) — Z1, 2026-12-23

**Godot does the same:** the preset (40k/armies/orks.json) marks U_WARBOSS_B as Warlord, and Ghazghkull Thraka has
SUPREME COMMANDER. FormationsPhase._validate_warlord_designation (FormationsPhase.gd:994) refuses
CONFIRM_FORMATIONS with "Ghazghkull Thraka has Supreme Commander and must be your Warlord". Neither ArmyListManager
nor the phase moves the Warlord. The player picks Ghazghkull in FormationsDeclarationDialog's WARLORD DESIGNATION
dropdown (FormationsDeclarationDialog.gd:337-400, "(Auto-select)" by default). So the preset stays as it is.

**Web:**
- The engine offers DESIGNATE_WARLORD for each CHARACTER (formations.ts:683 = FormationsPhase.gd:1475-1490).
- On cp9 (5fd15d264) the action is only listed under a unit's "Unit actions" after selecting it in "Off the board" (`cp9-panel-probe.mjs`, `ghaz-02-selected.png`). It is hard to find, but it is there.
- Y1's Battle Formations form (e459915a5, on Y1 head 4c743b299) has Godot's Warlord dropdown up front. `ghaz-e2e.mjs`, real clicks, hot-seat orks vs adeptus_custodes, on a build of 4c743b299:
  - Confirm with (Auto-select): refused with Godot's message (`ghaz-y1-1-refused.png`).
  - Pick Ghazghkull Thraka, then Confirm: Ghazghkull is_warlord true, Warboss B false. P1 is confirmed, the hand-off happens, and the Player 2 form opens (`ghaz-y1-2-confirmed.png`). No page errors.

Run: `node ghaz-e2e.mjs http://127.0.0.1:<port>/game/` against a build of the game app that has Y1's form.
