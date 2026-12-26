# Wave-12 train: human-game --active stall at seq 505 (desktop, faithful)

Train head 41ee3ffa1 (claude/w40k-wave11-integration). `node packages/net/e2e/human-game.ts --active --profile faithful --viewport desktop`
(default bundle cf_g01, human P2), run while a phone run used the other CPUs.

- R3 FIGHT (phase 10), active P1 (AI). P1 consolidates (#500-#504); the last CONSOLIDATE result reports
  `trigger_attack_assignment: true` for the P2 unit U_WAZDAKKA_GUTSMEK_A (target U_CUSTODIAN_GUARD_D).
- The room opens decision d505.1 `attack_assignment` for P2, with **`responses: []`**: the human page cannot answer it,
  so the game stalls (game end not reached; the SQLite restart at seq 600 never happens: "seq -1").
- The AI page resyncs once: "room refused our CONSOLIDATE: waiting for P2 (attack_assignment)".
- Re-run alone on the same head: passes (round 5, resyncs 0). Timing-dependent, so the path that reaches it varies.

Files: `ai-page-stall-cf_g01-seq505.json.gz` (the runner's stall dump), `human-game-desktop-faithful.log`, `human-p2-3-final.png`.
