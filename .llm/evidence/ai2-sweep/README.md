# AI2 AI-vs-AI refusal sweep — evidence dumps

Produced by `web/packages/whatif/scripts/ai-refusal-sweep.ts` (root
orks-vs-custodes, fixed profile, seeds 1-50, both seat orders). Each `.json.gz`
is `{root, profile, swap, seed, aiSeed, round, phase, aiAction, error,
before:{state}}`: `before.state` is the state the refused `aiAction` was
dispatched against, so `registry.get(phase).validate(ctx, before.state,
aiAction)` reproduces the refusal.

| File | Owner | Kind |
|---|---|---|
| y6-co-dead-bodyguard | Y6 | USE_COUNTER_OFFENSIVE on attached char whose bodyguard is dead |
| y6-pile-in-dead-bodyguard | Y6 | PILE_IN on attached char whose bodyguard is dead |
| ai3-* | AI3 | movement refusals (dense terrain, cap, coherency, on-top, edge, fall back) |
| ai4-reroll-not-awaiting | AI4 | DECLINE_COMMAND_REROLL when none pending |
| ai2-* | AI2 | HI / charge leftovers |

Reproduce: `cd web/packages/whatif && node scripts/ai-refusal-sweep.ts --profile fixed [--swap] --seeds 1-50 --out <dir>`
