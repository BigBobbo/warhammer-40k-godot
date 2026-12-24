# seq-439 stall: P2 PLACE_RAPID_INGRESS_REINFORCEMENT with null positions

For AI4 and Y1. Captured 2026-12-24 by Z2.

- Code under test: scratch merge of Z2 84388d079 + Y6 ae27b2d95 (not pushed). A local-only dump hook was added to `human-game.ts` at the "policy loop (accepted, no progress)" branch; it is not committed.
- Command (from `web/`): `node packages/net/e2e/human-game.ts --active --out <dir>`
  - Defaults: bundle `replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz`, root `cf_g01`, human seat 2, desktop viewport, faithful profile.
- Result: stalled at seq 439 (phase 7, R4, active P1, waiting on P2, decisions `[["rapid_ingress",2]]`).

## Files
- `loop-cf_g01-seq439.json.gz` — `{bundle, root, human, active, viewport, seq, hashes, state, openDecisions, waitingOn, policyAction, lastResult, engineOffers}`.
  - `state`: the room's live GameState at the loop, i.e. at the open rapid_ingress decision `d438.1` (opened at seq 438).
  - `policyAction`: the exact action the AI sent, `_ai_description` included. `model_positions` is six `null`s; `placement_type: "deep_strike"`.
  - `lastResult`: the room's last result (USE_RAPID_INGRESS accepted for U_DEFFKOPTAS_B).
- `runner-log-excerpt.txt` — runner log lines around the stall, plus the final summary.

The earlier loop dumps (seq 100, 180) in the same run were not stalls: those loops made progress afterwards.
