// Compatibility entry point (Phase 0 S8, .llm/phase0-workspace-design.md §5.5, D8): the Godot windowed scenarios
// (40k/tests/scenarios/sp/*_builder_*.json "builder_e2e", run by 40k/tests/run_scenarios.sh) name this path. The
// script moved to web/apps/builder/e2e/e2e-multi-detachment.mjs; this builds web/dist if it is stale, then runs it.
await import('../../web/tools/e2e/ensure-built.mjs');
await import('../../web/apps/builder/e2e/e2e-multi-detachment.mjs');
