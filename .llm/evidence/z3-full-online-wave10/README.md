# z3-full-online on wave-10 epic-bell a7d4ea926 (+ driver-only commits)

- SEED 23: 29/29 (seed23-run.txt): 5 rounds to game over, P2 phone kill/rejoin R2, host restart R3, 0 desyncs.
- SEED 24: 18/19 twice (seed24-run.txt): the R3 host restart deadlocks.

## SEED 24 defect: restarted host cannot show the new relay code while P2 has an open decision

Steps (real relay, real clicks): R3, P2 (Orks, phone) is the active seat with its
`movement_phase_start` window open. The host browser closes; the phone shows
"host left — waiting for a new code". The host reopens and presses Resume on the room.
The app log shows `HostedGame …: resumed at seq 1249` and `relay code VVKT9K`, so the room
is reopened on the relay.

Seen (seed24-k4-host-resume-no-lobby.jpg): the host board shows MA-42's
"Waiting for opponent's stratagem decision…" blocker and no `#lobby-panel`. The new
code and invite link are never shown, so P2 cannot rejoin and the game cannot go on.

Cause: in `apps/game/src/ui/play.ts`, the overlay chain checks `opponentDeciding()`
(MA-42, f5c2ea53e) before `this.hosted && presence(2) !== true`, which is the lobby panel
with `#lobby-code` / `#invite-link`. SEED 23 passed because P1 was the active seat when
the host left, so no P2 decision was open.
