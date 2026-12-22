// Installed-user upgrade test for /terrain/ (Phase 0; see upgrade-lib.mjs for what it checks).
//
//   node web/tools/e2e/upgrade/terrain-upgrade.mjs [--legacy DIR] [--new DIR]
//
// --legacy  a server/public tree of the release users have installed (CI: `git archive` of the
//           commit in web/tools/legacy-ref.txt). Default: server/public.
// --new     the tree to publish as the next release. Default: the legacy tree with its version bumped.
import { runUpgrade } from './upgrade-lib.mjs';

process.exit((await runUpgrade('terrain')) ? 1 : 0);
