// STRANGLER FACADE (Phase 0, .llm/phase0-workspace-design.md D3, §2.5 A14; listed in web/tools/strangler-facades.json).
// @w40k/builder-core/data-patches: the codex overlays and fixes applied to the 40kdc dataset.
// The final specifier is used by importers from the Combat Calc move (S7) on; this file forwards to the module's
// current home in the Army Builder until the builder moves, when `git mv` puts the real module here (S8) and the
// facade goes away. Every page loads it through this one specifier (boundary rule 6: one module instance per app).
// (No default export: the forwarded module has none, so `export *` forwards everything.)
export * from '../../../../server/public/js/lib/data-patches.mjs';
