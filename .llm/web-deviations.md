# Web vs Godot: deliberate deviations and open UI questions

Places where the web game knowingly does something different from the Godot game, or where a Godot behaviour does
not carry over to a browser. Each row names the owner, the status, and what the user is asked to decide (if anything).

| # | Area | Godot | Web | Status | Owner |
|---|---|---|---|---|---|
| 1 | Save & Load hotkeys: Ctrl+1..5 (save to slot) | KeybindingManager `save_slot_1..5` = Ctrl+1..5 (Main._unhandled_input) | Same binding (ui-kit HOTKEY_BINDINGS, `saveLoadHotkey`). Most desktop browsers keep Ctrl+1..8 for switching tabs and never hand the key to the page; headless Chromium does deliver it (z3-save-load e2e). The slots stay reachable from the dialog's Slot N Save buttons; Shift+1..5 (load) and `[` / `]` work. | **OPEN UI question for the user:** keep Ctrl+1..5 as in Godot, or pick a browser-safe binding for the web (e.g. Alt+1..5 or Ctrl+Shift+1..5)? | Z3 |
| 2 | Save & Load: where saves live | Desktop: local `.w40ksave` files (+ cloud list); web build: the relay's cloud saves | The browser's IndexedDB (`w40k-game-saves`), the engine's own `.w40ksave` text | Deliberate (no account system on the web app yet) | Z3 |
| 3 | Save & Load: Export / Import | Disabled on Godot's web build (SAVE-19: desktop only) | Enabled: Export downloads the `.w40ksave`; Import reads a `.w40ksave` (compressed desktop saves too) | Deliberate: the only way to move a browser save to another device / the desktop game | Z3 |
| 4 | Save & Load in an online game | SAVE-8: a guest cannot load; the host can (the state is re-sent) | A guest cannot load (Godot's text); the host cannot either ("not supported yet") | Gap (host load not ported) | Z3 |
| 5 | Deployment progress strip labels (gap-sweep row 91) | Main._update_deployment_progress hard-codes "Player 1 (Defender)" / "Player 2 (Attacker)", so a save where P1 is the Attacker shows P1 as Attacker in the header but "Defender" in the strip | Each player's real role: meta.defender / attacker, else Godot's own header rule (Main.update_ui:8913-8919: the first-turn player is the Attacker; none yet: P1 Defender) | Deliberate (the strip agrees with Godot's header) | Z3 |
