# Orks (cloud army) vs Custodes — web game, deployment + round 1 (Z1, 2026-12-23)

The play-test the coordinator asked for. Steps:
1. Build an Ork army in the real Army Builder and save it to the cloud as `Z1_Taktikal_Orks`. It's Taktikal Brigade: Warboss (warlord, Kill Kommanda), 2×Boyz, Nobz, Kommandos (Throat Slittas), Battlewagon, Deffkoptas, Big Mek with SAG, Weirdboy, Painboy, Gretchin.
2. Start a hot-seat web game: Settings → relay, New game → Refresh Cloud Armies → pick it vs `adeptus_custodes` → Start.
3. Play through Formations, deployment and both turns of round 1, driving the real UI with Playwright clicks on a persistent profile (so each script resumes the game).

Findings are in the report message (and below). The scripts are a scratch driver, kept for repro. They expect a relay on :19480 (`PORT=19480 node server/relay-server.js`) and the game app previewed on :19481 (`node preview.mjs` after `node rebuild.mjs`). Run them in this order: builder, start, formations, p2form, deploy (+deploy2), first, p2turn, waaagh, dajump, move1, toshoot, shoot, fire, finish.

## Ork rules seen working (UI + engine, matching Godot)
- Formations: leader attachments (Warboss→Nobz, Painboy→Boyz, Weirdboy→Boyz), embark, reserves (Deffkoptas Deep Strike).
- CALL DA WAAAGH! (Command): every Ork unit is riled up (5+ invuln, [ASSAULT], advance and charge). War Cry runs until turn 2. The button is gone after its once-per-battle use. It still holds in P2's round-2 turn.
- Da Jump (Weirdboy, Movement phase start window): psychic roll. On a 1 the unit is battle-shocked, then it goes to strategic reserves with Deep Strike. Same as Godot line for line.
- Deffkoptas Take to the skies (-2" move) checkbox. Dense terrain path refusal points to it.
- Shokk Attack Gun: 60" [BLAST, +1 hit] D3+3 S12 AP-4 D6+1, hits / wounds / Custodes saves, a model slain.

## Fixed here (ui-kit, Godot parity)
- CommandRerollDialog free-ability mode (CommandRerollDialog.gd:51-178): the Orks 11e Waaagh! free advance re-roll (WP-O34) now reads "Waaagh! — Free Re-roll" / "Re-roll (Free)" / "FREE, costs no CP". Before, it read "Use Command Re-roll (1 CP)".
- Unit card: the effective invulnerable save (Main.gd:9447-9456, LV-3). "5++" with "Waaagh!" under it while riled up; before, the datasheet's 6++.

## Gaps for other owners (repros in the report)
1. Faction / detachment stratagems are never registered in a web new game (board setup: no load_all_faction_stratagems). Affects all factions.
2. The last deployment placement is rejected: the board trial context has no seed (net-session.ts `new SeedSource()`), so FIRST_TURN_ROLLOFF onEnter throws.
3. Hot-seat with the cover unchecked never switches seats (apps/game core/hud.ts handoffAfter).
4. After a reload, a pending Command Re-roll decision has no prompt (it is built only from the dispatch result). Room.waitingOn() takes decisions[0] (P1), so the other seat's pending window never gets the hand-off: deadlock.
5. At the staged-shooting pause the phase panel still offers RESOLVE_SHOOTING. Clicking it re-rolls the weapon, and the unit could then SHOOT a second time ("Weapon 2 of 1").
6. Data, shared with Godot: the Battlewagon's base is base_mm 32 (a small circle). Same in Godot's 40k/armies Ork lists.
