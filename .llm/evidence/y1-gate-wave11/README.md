# Wave-11 gate slice (epic-bell 46a32435c), Y1

| Check | Result |
|---|---|
| human-game --active, desktop | game over, 254 clicks, 3 refused, 0 assisted, 0 desyncs |
| human-game --active, phone | game over, 276 clicks, 3 refused, 0 assisted, 0 desyncs |
| human-game passive | game over, 123 clicks, 2 refused, 0 assisted, 0 desyncs |
| ai-game | game end R5, 847 results, 0 desyncs (reload + SQLite restart) |
| board-net | 21/21 |
| opponent-deciding | 6/6 |
| host-gone-host-deciding | 7/7 |
| z3-cmc-online | 178/179, then 179/179 with this commit (hot-seat z3-cmc 142/142) |

z3-cmc-online, `cus_swift_as_the_eagle_reactive`: only one of Custodian Guard B's three models moved (m1 +80 px; m2 and m3 stayed). Board fb1e3813a: a Movement drag now carries ONE model (Godot MovementController); Shift-drag or long-press moves the whole unit. The step now drags each model (`all: true`).

The 3 refused clicks on desktop and phone come from one board gap at seq 205 (`hi-move-seq205-*`). After USE_HEROIC_INTERVENTION succeeded (2D6 = 7, move pending), the board still shows:
- the stale "Player 2: Heroic Intervention?" panel: every unit's Leap/Fray button and No Heroic Intervention. The engine refuses them: "Not awaiting Heroic Intervention decision";
- a raw "Apply Heroic Intervention movement for U_DEFFKILLA_WARTRIKE_B" unit action with no paths. The engine refuses it: "Missing per_model_paths".

Probably from Z2 8483d4056, which rebuilds the HI decision from the state while heroic_intervention_pending_charge is set. The game goes on (0 assisted).
