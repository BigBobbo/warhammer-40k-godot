// Vite plugin: the bundles carry only the version string of 40k/data/version_history.json
// (Phase 0, .llm/phase0-workspace-design.md §2.3, D5).
//
// @w40k/version imports the whole changelog (788 KB) as JSON so that Node tests and generators can read it. In a
// build that import is replaced by {"releases":[{"version":"<head>"}]}. W40K_VERSION_OVERRIDE sets the version
// for the release e2e fixture only (npm run build:release-fixture → dist-next/, never dist/).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const VERSION_HISTORY = fileURLToPath(new URL('../../../40k/data/version_history.json', import.meta.url));

export const changelogHead = () => JSON.parse(readFileSync(VERSION_HISTORY, 'utf8')).releases[0].version;

export const buildVersion = () => process.env.W40K_VERSION_OVERRIDE || changelogHead();

export const versionPlugin = () => ({
  name: 'w40k-version',
  enforce: 'pre',
  load(id) {
    if (id.split('?')[0] === VERSION_HISTORY) {
      const version = buildVersion();
      console.error(`[w40k-version] version_history.json -> {releases:[{version:'${version}'}]}`);
      return JSON.stringify({ releases: [{ version }] });
    }
  },
});
