# replay-coverage

## g189-g236: round 5 (exporter 2.1.0; g189-g212 from 0d5f65bfd, g213-g236 from 52cf69576)

Lists built for the conditions of the AI-usable stratagems round 4 did not fire
(`make_detachment_lists.py --round5`): `40k/armies/battlewagons.json` as Wreckas / Blitz Brigade (Firing
Deck transports, charging WAGONs), +2 Mek Gunz (Madcap Meks), +2 Beast Snagga Boyz (Da Big Hunt), +2
Caladius (Grav-Assault Force), + a Contemptor and a Telemon (Might of the Moritoi), `orks.json` Green Tide
/ War Horde; started at FORMATIONS (`*_preformations`: the AI declares reserves and transport embarks),
every Supreme Commander left out (Godot's AI never makes one Warlord: R1-7 = AI4-SUPREME). 6 pairs, both
seat orders; g213-g236 are the same fixtures with 24 more seeds. Committed: g207 GOADED INTO ACTION (Da Big
Hunt), g209 UNBRIDLED CARNAGE (Green Tide); each re-exported IDENTICAL, recorded mode hash-exact, COMPLETE
with the AI installed. The AI's declines over the 24 round-5 games (offered / used): ADVANCED STABILISERS
58/0, BEARERS OF HIS LIGHT 39/0, DRIVE-BY BUSTIN' 18/0, GOLDEN LIGHT OF THE MOIRAIDES 8/0, VINDICTIVE
ARTILLERISTS 7/0, VIGIL UNENDING 7/0, UNCEASING ONSLAUGHT 7/0, WHERE D'YA FINK 4/0, IMPENDING KRUNCH 2/0;
MOB MENTALITY and BREAKIN' HEADS never offered. Round 5b (g213-g236) adds g219 WHERE D'YA FINK YOU'RE GOING?
(Da Big Hunt) and g234 MOB MENTALITY (Green Tide), each re-exported IDENTICAL, recorded mode hash-exact,
COMPLETE with the AI. Its declines (offered / used): ADVANCED STABILISERS 81/0, BEARERS OF HIS LIGHT 53/0,
DRIVE-BY BUSTIN' 14/0, GOLDEN LIGHT OF THE MOIRAIDES 11/0, VINDICTIVE ARTILLERISTS 10/0, UNCEASING ONSLAUGHT
8/0, GOADED INTO ACTION 7/0 (used 1/1 in round 5), VIGIL UNENDING 2/0, IMPENDING KRUNCH 1/0; BREAKIN' HEADS
never offered.

## g153-g188: round 4 (exporter 2.1.0, from 97f465b45)

Nine pairs aimed at the AI-usable stratagems no earlier round fired (`make_detachment_lists.py --round4`):
Kult of Speed and Blitz Brigade on the Orks base, Green Tide / War Horde / Blitz Brigade on
`40k/armies/orks.json` (20-model Boyz, Warbosses, a Battlewagon), against the Custodes detachments with
unfired stratagems; both seat orders, two seeds each. The 3 committed fire a stratagem for the first time:
g159 DELICIOUS EATING SQUIGS (Kult of Speed), g166 VICTORY BEFORE DEATH (Grav-Assault Force), g175 ANATHEMA
BLADEMASTERY (Null Maiden Vigil); each re-exported IDENTICAL, recorded mode hash-exact, and COMPLETE with the
AI installed. The other 33 are manifest-only. HULKING BRUTES / SPEEDIEST FREEKS / GROT SHIELDS cannot fire in
an AI-vs-AI game (Godot defect R1-6, `.llm/godot-defects-copied.md`).

## g127-g152: round 3 (exporter 2.1.0, from 21692b2bb)

The 13 pairs with seats swapped (`make_detachment_lists.py --swapped`), two seeds each. The 7 committed
(g128, g131, g135, g136, g137, g143, g144) fire the rules round 3 adds: ARMED TO DA TEEF, TOO ARROGANT TO
DIE (Bully Boyz), SLAYERS OF NIGHTMARES (Emissaries Imperatus), CRAZED RAMPAGE (Dread Mob), FLYIN' HEADBUTT,
WHIRLIGIG EVASION (Flyboyz), HIT 'EM HARDER (War Horde), WHILE THEIR BACKS ARE TURNED (Taktikal Brigade), NO
ESCAPE's flag (Shadowkeepers); each re-exported IDENTICAL. With the AI installed g131 / g136 / g144 stop at a
Movement-end stratagem flag (IMPENETRABLE BASTION / DUBIOUS RESTRAINT), the same gap as g110 / g118: all five
are COMPLETE with Z1's b179e9dc7 (R1 checked on R1 315b43f35 + Z1 6e5eaddb5), and on cp14 (Z4's form of the
fix): every committed game is COMPLETE with the AI installed.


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
