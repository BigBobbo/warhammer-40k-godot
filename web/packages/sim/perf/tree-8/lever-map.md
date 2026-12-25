# Lever map on tree 8 (SIM)

Tree 8 = **69ba6e10** (`perf-tree-8.sh`): epic-bell checkpoint 4 7195771ae plus the exact perf heads listed in the script.
- Games are identical to trees 6 and 7: `bench --check` against `tree-7/perf7-*.json` after every merge step.
- `tree-8/perf8-*.json` holds the same hashes.

**Budget:** 3×200 in under 60 s at W = 4.

| root | tree 7 | tree 8 | needed now |
|---|---|---|---|
| orks-vs-custodes | 148.6 s | **127.7 s** (−14%) | **2.13×** |
| ironhands-vs-wolves | 417.0 s | **311.0 s** (−25%) | **5.18×** |

- Tree 7 vs tree 8 is a back-to-back A/B. Orks is the mean of 2 runs each: tree 7 145.1 / 152.0 s, tree 8 123.0 / 132.5 s. Ironhands is 1 run each.

## 3×200 at W = 4, tree 8

| root | full game | after 1 round | after 2 rounds |
|---|---|---|---|
| orks | 127.7 s | **34.8 s ✓** | 75.0 s |
| ironhands | 311.0 s | **42.0 s ✓** | 149.4 s |

## Lever shares on tree 8 (disjoint, `tools/levers.mjs`)

Compared with tree 7 + Y1 L2, from 8-game profiles. Realistic ceilings as before; L2 is now 50% of what is left.

| # | lever | orks | ironhands | realistic | owner / status |
|---|---|---|---|---|---|
| L1 | targeting + LOS | 10.4 → **8.1%** | 23.4 → **16.8%** | 60% | **AI1**: prepared kernels and content-keyed caches (9242879e1) are in; AI1's detection cache is pending. **Y4**: memo removed (328758c5) |
| L4a | AI thinking: movement | 12.8% | 13.7% | 35% | **AI3** (51ed3f80e in) |
| L4b | AI thinking: other | 13.5% | 11.2% | 25% | **AI2** charge-move (in); AI1 shooting; AI4 driver |
| L4c | AI movement driver: stage + confirm | 8.6% | 11.2% | 30% | **AI4** + **Y3**: in progress (tree 8.1) |
| L6 | clone family | 5.1 → 4.2% | 5.9 → 3.3% | 90% | **C1** APIs; swaps by Y3, Y4, AI3 are in; the rest are open |
| L7 | GC | 5.7% | 5.9% | 40% | follows L6 + allocation-free geometry |
| L3 | window offers (outside overwatch targeting) | 5.0% | 4.3% | 50% | **AI2**: in progress (tree 8.1) |
| L5 | availableActions: charge / movement / fight / command | 4.9% | 6.5% | 50% | **Y5**, **Y3** (in), **Y6** fight (open) |
| L10 | codex helpers | 7.6% | 5.0% | 40% | **Z5** SM detection (in), **Z4** Custodes 179995fab (in), **Z3** (in); the rest are open |
| L2 | objective control | 1.7% | 1.2% | 50% | **Y1 (done)** |
| L11 | per-query lookups | 2.2% | 3.4% | 60% | AI2 (attached); the rest are open |
| L12 | fight runtime flush / reload | 2.4% | 1.5% | 80% | **Y6** (open) |
| L8 / L9 | geometry rest / engagement | 2.2 / 1.6% | 1.6 / 2.7% | 50% | **AI1** / **AI2** ErSet (in) |
| L14 / L13 | JSON equality / formatting | 0.1 / 0.5% | 0.2 / 0.4% | 50 / 70% | mostly done |
| L16 | engine tail | 17.8% | 10.5% | 15% | phase owners |

**Cumulative from tree 8** (1/(1−Σ share×ceiling) over the table above):

| root | realistic | stretch | needed |
|---|---|---|---|
| orks | **×1.63** (≈79 s) | ×2.57 (≈50 s) | ×2.13 |
| ironhands | **×1.71** (≈181 s) | ×2.88 (≈108 s) | ×5.18 |

### Remaining gap at W = 4

- **Orks:** realistic exact levers leave ≈79 s against 60 s, a gap of ×1.31. Stretch ceilings would meet it.
- **Ironhands:** realistic leaves ≈181 s, a gap of ×3.0. Even stretch (108 s) is ×1.8 short.
- **Without a USER DECISION, the full-game criterion holds only for orks, and only with every lever near its stretch ceiling.**

## USER DECISION levers (not applied)

| lever | tree 8 | with the realistic exact levers |
|---|---|---|
| Horizon: after 1 round | orks 34.8 s ✓, ironhands 42.0 s ✓ | both ✓ |
| Horizon: after 2 rounds | orks 75.0 s, ironhands 149.4 s | orks ≈46 s ✓, ironhands ≈87 s ✗ |
| W = 8 (compute is 99% of worker time) | orks ≈64 s, ironhands ≈156 s | orks ≈39 s ✓, ironhands ≈91 s ✗ |
| W = 16 | orks ≈32 s ✓, ironhands ≈78 s | ironhands ≈45 s ✓ |
| Fewer play-outs, n = 100 | orks ≈64 s, ironhands ≈156 s | orks ≈39 s ✓, ironhands ≈91 s ✗ |
| Cheaper rollout policy, adaptive stopping, per-root budget | — | see `tree-6/lever-map.md` |

**Caveats**
- Full-game orks runs vary by about ±7%. The 8-game profiles are single runs: the orks total self time reads +1.4% against tree 7 + Y1, while the 3×200 A/B says −14%. For orks, trust the A/B.
- The horizon runs are single runs.
- Ceilings are estimates.

## Registry changes since tree 7

- **In tree 8:** Y1 L2; AI1 content caches + L7 scalar; Y4 C1 swaps + weapon inputs + memo removal; Y3 canonical segments + movement C1 swaps; Z4 Custodes codex; AI2 ErSet / charge-move / L11 scope; Z5 SM detection; AI3 L4a prefilters + movement locals.
- **Tree 8.1 queue:** AI4 L4c (+Y3), AI2 L3, AI1's detection-cache commit, Y6 fight perf if any.
- **Out:** C1 1995eb8ab (L2b), no gain on top of Y1.
