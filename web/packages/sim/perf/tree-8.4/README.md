# Tree 8.4 (SIM)

Tree 8.4 = **8369644a** (`perf-tree-8.4.sh`, which builds 8 → 8.3 first) = 8.3 + AI2 88b409fba (snap visibility reads the stamp-safe view's source state) + Z1 fe8f3f312 (Ork path-copy views; `owned()` diff values) + C1 90acc1afb (`appliedView`; brings 314fe0dc1 loadSave layouts and e41deb928).
- **AI4's L4c (Y3 93d11aec) is not a step here:** it is the same code as the c84bd2ead patch already in tree 8.1 (identical `wall-overlap.ts` and tests, `PURE_MEMO` present). Y3's −8% / −13% was measured on a branch without it.
- **Games identical** to trees 6–8.3 after every step. The 600-game outcome tables of 8.3 and 8.4 are identical on both roots.
- **Gates:** `tsc -b` clean; sim 74; whatif 31; engine 1120 (incl. scenarios 715, save-terrain-layout).
- **Pre-existing red, also on 8.2 / 8.3:** engine `save-load-terrain.test.ts` ("…and the typed wrapper would not") fails. It is Y1's 363d0db2b assertion against the typed state; Y6's ad045ff8b now reads typed polygons. Reported to the owners.

## Same-session 3×200 at W = 4, one step at a time

| tree | orks full (2 runs) | ironhands full |
|---|---|---|
| 8.3 | 103.9 / 109.9 → **106.9 s** | **246.9 s** |
| + AI2 88b409fba | 103.6 / 116.9 → 110.2 s | 246.0 s |
| + Z1 fe8f3f312 | 105.1 / 112.3 → 108.7 s | 235.1 s |
| + C1 90acc1afb = **8.4** | 102.6 / 109.5 → **106.1 s** | **240.1 s** |

- 8.4 vs 8.3 is −0.7% (orks) and −2.8% (ironhands). No single step clears the run-to-run spread (±5%: 8.3 orks ran 103.9 and 109.9). These steps' profile-share gains (each < 1% of the profile) are below what 3×200 can resolve.

| root | after 1 round | after 2 rounds | full | needed |
|---|---|---|---|---|
| orks | 26.8 s ✓ | **57.1 s ✓** | 106.1 s | ×1.77 |
| ironhands | 33.1 s ✓ | 110.8 s | 240.1 s | ×4.00 |

The lever shares, owners and gap are as in `tree-8.3/lever-map.md`: the shares moved by under 1 pt.
