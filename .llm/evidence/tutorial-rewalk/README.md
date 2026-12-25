# Tutorial re-walk after wave 10 — evidence (AI2, 2026-12-25)

`cd web && npm run test:e2e:tutorial` on epic-bell a7d4ea926 + the tutorial commits only
(fb3d84378, aaf62f4e1, cd8006897, af74e0d83, 179b4b5ce, bb26cb58e, cherry-picked in that order: clean):
30/30 passed (desktop 15/15, phone 15/15), no Skip Step.

One summary card per lesson and device (`tutorial-<device>-<lesson>-summary.jpg`), plus
`tutorial-desktop-t6_krumpin-enemy-dock.jpg`: the AI's melee as an ENEMY MELEE dock the human defender steps
(before af74e0d83 it read "Waiting for Player 2 to continue" and the game stalled).
