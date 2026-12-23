# replay-coverage

## g127-g152: round 3 (exporter 2.1.0, from 21692b2bb)

The 13 pairs with seats swapped (`make_detachment_lists.py --swapped`), two seeds each. The 7 committed
(g128, g131, g135, g136, g137, g143, g144) fire the rules round 3 adds: ARMED TO DA TEEF, TOO ARROGANT TO
DIE (Bully Boyz), SLAYERS OF NIGHTMARES (Emissaries Imperatus), CRAZED RAMPAGE (Dread Mob), FLYIN' HEADBUTT,
WHIRLIGIG EVASION (Flyboyz), HIT 'EM HARDER (War Horde), WHILE THEIR BACKS ARE TURNED (Taktikal Brigade), NO
ESCAPE's flag (Shadowkeepers); each re-exported IDENTICAL. With the AI installed g131 / g136 / g144 stop at a
Movement-end stratagem flag (IMPENETRABLE BASTION / DUBIOUS RESTRAINT), the same gap as g110 / g118: all five
are COMPLETE with Z1's b179e9dc7 (R1 checked on R1 315b43f35 + Z1 6e5eaddb5).


## g101-g126 (exporter 2.1.0, from 9f0cd34c1)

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

Why a directory of their own: these games reach rules no other recording reaches, and the corpus-scanning
oracle tests over `replay/` + `replay-extra/` would fail on them until their owners close the gaps they show
(R1, 2026-12-23, routed):
- `ork-stratagem-recorded-uses.test.ts` (Z1): g103 INSTINCTIVE HUNTERS effect diffs; g108 INFESTED WAR ZONE
  re-offered; g110 DUBIOUS RESTRAINT `mission_manager.sticky_objectives` diff; g125 GRAB IT flag cleared at
  END_SHOOTING.
- `attack-summary.test.ts`: 12 more recorded SHOOTs not reproduced by an isolated dispatch (budget 60).
- full replay with the AI installed: g110 / g118 Movement-end stratagem flags (Z1 / Z4).
Owners add this directory to their scans once fixed. Pins: engine `replay-coverage-bundles.test.ts`
(recorded mode hash-exact), ai `ork-custodes-full-replay-coverage.test.ts`.
