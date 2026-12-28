# Ork fighting loop (vs Custodes)

Asked for 2026-12-28, after `.llm/ork-primary-loop.md` found that Orks lose the fight, not the race.

**Question**: which charges, targets and stand-offs make the Orks trade better against Custodes?

- **Control**: `fixed` plus `AI5-DEPLOY-FIT` (the deployment fix is measured by itself first, on the
  baseline's own seeds, against all three opponents).
- **Diagnose first**: `web/tools/ai-lab/fight-diag.ts` gives the points lost by phase, turn, dealer and victim,
  and what each charge dealt and cost by the end of that Fight phase.
- **Tuning**: seeds 31001-31100, both seats (200 games per arm). 60 games were too few last time
  (standard error 2.5-4 VP).
- **Held-out**: seeds 50001-50100, both seats, played once, by the final candidate and the control.
  40001-40100 are spent.
- **Accept** only if on the held-out seeds the Ork VP margin improves by more than 2 standard errors.
  Then Orks vs Marines and vs Wolves: the margin must not fall by more than 2 standard errors, and every
  game completes.
- One change at a time, each behind its own opt-in ID (or a profile value while screening).
- Stop after 5 candidates and report, accepted or not. Nothing merges to `main` without the user.
