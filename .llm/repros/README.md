# Repros (Y1)

`y1-g68-fight-stall-seq239.json.gz`: the fight-phase stall in g68, Custodes human P1, active human runner.
- How it was made: `--bundle replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz --root g68
  --human 1 --active`, net/e2e at a8462c6d6, run on a scratch merge with Z2 6f783de3 and the AI4 head.
- The room is `lockstepContext(tables, state, rng, { aiData, seed: inActionSeed (777) }, humanSeats [1])`.
- `before.state` is the room's state after result #236. It was rebuilt from the room's own results and
  its sync hashes match the room's (`before.hashes`). `before.rng` is the RNG share at that point:
  testModeSeed 4068, counter 87.
- `results` are #237–#239 as the room applied them (player, action, RNG after, hashes):
  - #237 P2 END_FIGHT (the Fight step ends, 12.04);
  - #238 P1 CONSOLIDATE U_CUSTODIAN_GUARD_B;
  - #239 P2 SELECT_FIGHTER U_GRETCHIN_B. It is accepted and opens a pile_in for P2, but the engine then
    offers only P1's END_CONSOLIDATION, so neither seat can act.
