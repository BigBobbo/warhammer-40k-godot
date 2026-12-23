# replay-extra

Batch bundles that `test/fixtures/replay/` keeps manifest-only (see its
`MANIFEST.json`, same sha256) but that other oracles were exported against:

| bundle | needed by |
|---|---|
| g02, g06 | `godot-movement-fight-goldens.json.gz` (2.7), `godot-targeting-goldens.json.gz` (2.2), `scripts/bench-engagement.ts` |
| g08 | `godot-targeting-goldens.json.gz` (2.2) |

Restored byte-identical from 866b301. Kept out of `replay/` so the coverage
meter and the batch replay tests (which scan `replay/`) are unchanged. Tests
find a bundle in either directory through `test/support/bundle-path.ts`.

`g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz`: Adeptus Custodes (Guardians of the
Throne, 40k/armies/adeptus_custodes.json, with the Shield-Captain on Dawneagle Jetbike) vs
Orks, exporter 2.1.0 from 3c7ffc3, re-exported IDENTICAL; replays hash-exact in recorded
mode. The only recorded SWEEPING_ADVANCE (Sweeping Advance oracle, Z3): action 522
(steps[568] of fromBundle; phase_completing, processed in FIGHT, R4 P1), after the Jetbike
fights (actions 507-521). batch-matrix row g68 (milestone jetbike_sweeping_advance; g46-g49,
g66, g67, g69 recorded no offer).


## g70-g77: FORMATIONS, Firing Deck, more Orks vs Custodes (exporter 2.1.0, from a39015a)

`MANIFEST.json` lists them with sha256 (g74, g76 manifest-only); every bundle re-exported
IDENTICAL (compare_bundles.py) and replays hash-exact in recorded mode
(`test/replay-coverage-bundles.test.ts`).

| rows | fixture | what it covers |
|---|---|---|
| g70, g72 (Orks P1), g71, g73 (Custodes P1) | `{orks_bw_custodes,custodes_orks_bw}_2000_preformations` | starts at FORMATIONS (phase 0): DECLARE_LEADER_ATTACHMENT, DECLARE_TRANSPORT_EMBARKATION (3 Battlewagons, Firing Deck 11), DECLARE_RESERVES, CONFIRM_FORMATIONS, then the ROLL_OFF phase (ROLL_OFF_DEPLOYMENT, ROLL_OFF_FIRST_TURN) and deployment. Firing Deck shots: SHOOTs whose `unrecorded_diffs` set `units.<Battlewagon>.flags.firing_deck_weapons` (g70: 9, g71: 1, g72: 4, g73: 10 actions) |
| g75, g77 (g74, g76 manifest-only) | `asym_2000_predeploy` / `asym_orks_custodes_2000_predeploy` | more Orks-vs-Custodes games (what-if root states) |

Engine mode (a39015a + this tree): all four FORMATIONS games pass FORMATIONS, ROLL_OFF and
DEPLOYMENT; g71/g72 then stop at the first CONFIRM_UNIT_MOVE after a CONFIRM_DISEMBARK
("No active move for unit": Godot opens a move for the disembarked unit, the engine does
not), the rest at the unported `AIPlayer._on_secondary_requires_interaction` (AI4).

## g79, g80: PURGATION SWEEP (Null Maiden Vigil Custodes vs Orks, exporter 2.1.0, from f58dfab8e)

For AI1 (the stratagem cannot be reached by pokes: Godot re-stamps loadouts on load). Custodes =
`40k/armies/adeptus_custodes.json` as a Null Maiden Vigil army
(`40k/tools/parity/make_custodes_nmv_army_list.py`, two Witchseeker Squads with [TORRENT] flamers),
vs Orks `recon_stomps`. Both re-exported IDENTICAL, recorded mode hash-exact, in `MANIFEST.json`.

| bundle | Custodes seat | PURGATION SWEEP (AI window decisions; actions carrying `cus11e_purgation_sweep`) |
|---|---|---|
| g79 | P1 | 3 (actions 214, 396, 650) |
| g80 | P2 | 1 (action 542) |

## g83: Custodes Lions of the Emperor with Allarus on the table (exporter 2.1.0, from 91c18554e)

For Y1's net human-game e2e (`--bundle <path> --human 1`): Custodes (`custodes_lions`, Lions of
the Emperor) P1 vs Orks (`battlewagons`), from the predeploy fixture `custodes_orks_bw_2000_predeploy`
(no reserves declared). U_ALLARUS_CUSTODIANS_A (3 models) is deployed at action 0; the first
Command phase (after action 31) is P1's, so UNLEASH THE LIONS (a panel stratagem; the AI never
uses it) is reachable by the human seat. 1075 actions, re-exported IDENTICAL. Not covered: the
Neutronium Cascade Mine enhancement (not in the data) and Sweeping Advance (the Dawneagle
Jetbike's, a Guardians of the Throne list: g68).

## g101-g126: rule coverage (exporter 2.1.0, from 9f0cd34c1)

One Orks and one Custodes list per Codex 11e detachment the corpus never played
(`40k/tools/parity/make_detachment_lists.py`: `ork11e_codex_test.json` / `cus11e_codex_test.json` +
the Dawneagle Jetbike, only the detachment changed), paired into 13 predeploy fixtures
(`fixtures/cov_*_predeploy`), two seeds each (rows g101-g113, g114-g126). `40k/tools/parity/rule_coverage.py`
counts the rules each fires; the 14 committed bundles are the smallest set firing every rule the 26 fire
(one per pair, plus g124, the only ORKS IS NEVER BEATEN). The other 12 are manifest-only (`MANIFEST.json`
sha256; regenerate with `run_batch.sh --only=<id>` from 9f0cd34c1). Each committed one re-exported
IDENTICAL and replays hash-exact in recorded mode; with the AI installed 12 are COMPLETE, g110 and g118
stop at a Movement-end stratagem the engine does not apply yet (ai `ork-custodes-full-replay-extra.test.ts`).
Table: `.llm/orks-custodes-rule-coverage.md`.
