// STRANGLER FACADE (Phase 0, .llm/phase0-workspace-design.md D3, §2.5 A14; listed in web/tools/strangler-facades.json).
// @w40k/data/40kdc: the vendored 40kdc-data browser bundle (scripts/40kdc/bundle-browser.mjs; MIT, 40kdc.alpacasoft.dev).
// Used by Node-side tests and tools from the Combat Calc move (S7) on; the apps reach it through
// @w40k/builder-core/store. This file forwards to the bundle's current home until the builder moves, when `git mv`
// puts the real module here (S8) and the facade goes away.
// (No default export: the forwarded module has none, so `export *` forwards everything.)
export * from '../../../../../server/public/js/vendor/40kdc-data.mjs';
