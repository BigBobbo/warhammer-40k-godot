// STRANGLER FACADE (Phase 0, .llm/phase0-workspace-design.md D3, §2.5 A14; listed in web/tools/strangler-facades.json).
// @w40k/three-calc: the vendored three.js subset (MIT; LICENSE next to the vendored file).
// The final specifier is used by importers from the first app move on; this file forwards to the module's current
// home until its provider moves, when `git mv` puts the real module here (S7) and the facade goes away.
// (No default export: the forwarded module has none, so `export *` forwards everything.)
export * from '../../../server/public/js/vendor/three-calc.mjs';
