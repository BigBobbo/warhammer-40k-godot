# Tree 8.5 (SIM)

Tree 8.5 = **36ba00b9** (`perf-tree-8.5.sh`, which builds 8 → 8.4 first) = 8.4 + AI2 ed581f87e + C1's `.llm/patches/tree83-c1-candidate.patch` (2e6be72a0) + Y2 5a6895a9.
- **AI2 ed581f87e:** `getEligibleTargets` hoists Hunter keywords + Pistol per weapon.
- **C1's patch:** `appliedView` / `scratchState`; Y4 kill-scan → `scratchState`; Z5 SM snapshot sites; `owned()` producers in Y2 / Y5 / Y4 / Z5. On conflicts: `core/diff.ts` and the core index are C1's; the Ork `withApplied` stays Z1's path copy (fe8f3f312, the owner's newer form).
- **Y2 5a6895a9:** the save-load-terrain test now asserts "reads the same", after Y6 ad045ff8b.

**Exactness:**
- Games identical to trees 6–8.4 after every step, in normal and `W40K_OWNED_FREEZE=1` mode.
- The 600-game outcome tables of 8.4 and 8.5 are identical on both roots.

**Gates:** sim 74; whatif 31; ai 358; engine 1914 (segments, charge, epoch, eligibility, engagement, objective, movement, visibility, faction gate, scenarios, save*, applied*, shooting*, command*, sm11e*, ork*); `tsc -b` clean.

## Same-session 3×200 at W = 4

| tree | orks full (2 runs) | ironhands full |
|---|---|---|
| 8.4 | 111.0 / 109.5 → **110.2 s** | **242.3 s** |
| + AI2 ed581f87e | 114.2 / 108.5 → 111.3 s | 220.9 s (−8.8%) |
| + C1 patch + Y2 test = **8.5** | 104.5 / 104.0 → **104.3 s** (−5.4%) | **209.9 s** (−13.4%) |

| root | after 1 round | after 2 rounds | full | needed |
|---|---|---|---|---|
| orks | 22.7 s ✓ | **49.3 s ✓** | 104.3 s | ×1.74 |
| ironhands | **29.1 s ✓** | 102.8 s | 209.9 s | ×3.50 |

## Shares on 8.5 and the exact-lever gap

L12 (closed) and L14 (done) are no longer counted.

| lever | orks | ironhands |
|---|---|---|
| L16 engine tail | 18.8% | 11.8% |
| L4a AI movement | 14.2% | 16.3% |
| L4b AI other | 14.1% | 12.0% |
| L1 LOS | 8.0% | 14.8% |
| L4c driver staging | 5.9% | 9.9% |
| L10 codex | 6.6% | 5.6% |
| L5 availableActions | 4.6% | 5.2% |
| L3 window offers | 5.1% | 4.1% |

| root | realistic exact | stretch | needed |
|---|---|---|---|
| orks | ×1.56 (≈67 s) | ×2.37 (≈44 s) | ×1.74 |
| ironhands | ×1.64 (≈128 s) | ×2.64 (≈80 s) | ×3.50 |
