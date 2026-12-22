// The Combat Calc app version shown in the header: the newest entry in 40k/data/version_history.json, through
// @w40k/version (Phase 0 S7, .llm/phase0-workspace-design.md §2.3). No hand-kept pin: the build's service worker
// names the same version in its cache (w40k-calc-<version>), and web/tools/check-dist.mjs checks both.
export { APP_VERSION as CALC_VERSION } from '@w40k/version';
