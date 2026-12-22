// Load the `playwright` package for the web/tools scripts (url-inventory, parity-shots, upgrade tests).
//
// Kept apart from harness.mjs, which must import only `node:` builtins (A17). Until web/package.json
// has playwright as a devDependency (S5), it is resolved from server/node_modules, where the e2e
// scripts in server/tests get it today.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { SERVER_DIR } from './harness.mjs';

/** The playwright module: from web/node_modules if installed there, else from server/node_modules. */
export async function loadPlaywright() {
  try {
    const pw = await import('playwright');
    return pw.chromium ? pw : pw.default;
  } catch (e) {
    if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
  }
  try {
    return createRequire(join(SERVER_DIR, 'package.json'))('playwright');
  } catch (e) {
    throw new Error(`playwright is not installed in web/ or server/ (run: cd server && npm ci): ${e.message}`);
  }
}
