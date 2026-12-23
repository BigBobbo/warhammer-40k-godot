# Shooting + fight player-side e2e — ONLINE (Y4)

`cd web && npm run test:e2e:y4-shoot-fight-online` (`apps/game/e2e/shooting.ts --online`).

Set-up: one relay room per scenario (net's legacy relay; `RELAY_URL=ws://…` for a real one). P1 hosts on a desktop context (`?scenario=<id>&mode=host`, test-host). P2 joins on a phone context (Pixel 7) from the host's invite link. Every step is a real click or tap on the screen of the seat it belongs to. After every step, both clients' room sync hash (NetClient.syncHashes) is compared. The defender's phone is closed and reopened from the invite link while its saves prompt is pending.

Run on a local tree: Y4 47f446e72 + Y5 aa90040a + Z2 d89886e7 + `.llm/patches/game-mount-y5-skipdialogs-log.patch`. Result: **39/39**.

| scenario | cards used (seat whose screen answered) | steps compared / mismatches | defender rejoin at saves prompt |
|---|---|---|---|
| shoot_orks_defend | PRIME TARGET (P1), GROT SHIELDS (P2 reactive), TIP OF THE TALON (P1), SMOKESCREEN (P2 reactive) | 26 / 0 | same WoundAllocation "Saves — Breaka Boyz" at #16, same hash |
| shoot_custodes_defend | CLOSE-RANGE DAKKA (P1), IN AURAMITE CLAD ×2 (P2 reactive), KUSTOM DAKKA (P1) + split fire, Rokkit Barrage (P1), Vengeful Surge (P2, reactive move on the phone) | 29 / 0 | same "Saves — Shield-Captain Alpha" at #9 |
| overwatch_orks | FIRE OVERWATCH (P2, movement_phase_end, on the phone) | 5 / 0 | — (no defender saves prompt) |
| fight_dialog | HIT 'EM HARDER (P1), VIGIL UNENDING (P2), ORKS IS NEVER BEATEN (P1); the board AttackAssignmentDialog on both seats (BATCH_FIGHT_ACTIONS); melee saves on the defender's screen; Z4-10 checks | 14 / 0 | same "Saves — Allarus Custodians" at #8 (melee saves) |

Notes:
- The full state hash (computeStateHash) differs between clients by design. A client's own rules reads stamp `_loadout_version`, `_loadout_checked` and the models' `*_loadout` lazily, as Godot does, and net's sync hash leaves them out (SYNC_HASH_EXCLUDED). The check therefore compares the sync hash.
- Free abilities (Rokkit Barrage, Vengeful Surge) are still unnamed in the game log. Y5's logEntryFromDispatch names `stratagem_used` only.
- Screenshots: `web/test-results/game-shooting-online/<scenario>/` (`-P1-` / `-P2-` = whose screen), plus `00-host-lobby.png` and `rejoin-host-disconnect.png`.
