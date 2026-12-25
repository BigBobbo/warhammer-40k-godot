// @w40k/version: the app version, read from the changelog (Phase 0, .llm/phase0-workspace-design.md §2.3, D5).
//
// One source: 40k/data/version_history.json releases[0].version (CLAUDE.md "Version / changelog": every
// player-facing change prepends a release there). Works as-is in Node (tests, generators, e2e oracles) through
// the JSON import. In a Vite build, tools/vite/version-plugin.mjs replaces the 788 KB JSON with
// {releases:[{version}]}, so a bundle carries only the version string (W40K_VERSION_OVERRIDE sets it for the
// release e2e fixture only).
import history from '../../../40k/data/version_history.json' with { type: 'json' };

export const APP_VERSION = history.releases[0].version;
