# Parked: lever B, fight-sequencer engagement scope (C1, 2026-12-23)

Patch: `c1-lever-b-engagement-scope.patch` (applies on claude/w40k-c1-cleanup b3ae2b04c = cp13 + C1).
Coordinator decision: NOT landed. It is under the 2% bar, and the default what-if horizon is now the
end of battle round 1, where fights are rarer. Kept here so it can be revived.

## What it does

The fight sequencer's `withEngagementMemo` already memoises `isUnitEngaged` per unit for one constant
board. Each new unit's query still rebuilt every other unit's ErSet (rules/engagement.ts), which is
quadratic in units. The patch:
- shares the region's ErSets: `isUnitEngagedInScope(unitId, board, scope)`;
- does so only when the wrapped `isUnitEngaged` is the default one
  (`markDefaultIsUnitEngaged` on targeting-deps' `engagementDeps`, which both the fight runtime and
  AI2's fight ports use); custom deps keep the unscoped path;
- adds `W40K_ENGAGEMENT_SCOPE_CHECK=1`, which compares every answer with `isUnitEngaged`;
- adds `test/engagement-scope.test.ts`.

It is exact under the precondition the memo already has: the board is not written while the region
holds results.

## Evidence (tree 9.4 = 9.3 + AI3 f8edc4704 + C1 lever 5; g20 R2 · P1 · MOVEMENT recipe)

**Exactness:**
- bench --check, both roots: normal, W40K_OWNED_FREEZE=1 and W40K_ENGAGEMENT_SCOPE_CHECK=1 +
  W40K_LOS_CHECK=1 are all identical to cp12;
- segment survey --check: no segment worse;
- fight / engagement tests 106/106, normal and check mode;
- mid-game Node 3×200, W=4: 600/600 identical to the browser run in all 4 interleaved runs;
- midgame-prof fingerprints identical.

**Gain:** the host was noisy, so wall clock could not resolve it (W=4: base 110.4 / 115.4 s,
B 115.7 / 112.2 s). CPU-profile shares, 80 play-outs each:

| function | base | with B |
|---|---|---|
| isUnitEngaged (inclusive) | 4.08% | 1.10% + 1.30% in scope = 2.40% |
| erSetOn | 5.02% | 3.39% |

Net about 1.6–1.7%. An earlier prototype wall-clock pair (−3.3%) was within host noise.

## How to revive

- Extend the scope to `checkUnitsInEngagementRange` inside the fight runtime's `engagementScope`
  regions: unitsInER, the consolidation scans, katah aiScore and the phase-enter flags. That is about
  0.9% more of erSetOn, so roughly 2.3% in total, on a fight-heavy horizon.
- Re-measure on the horizon in use before landing.
