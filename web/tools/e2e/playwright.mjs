// Load the `playwright` package for the web/tools scripts (url-inventory, parity-shots, upgrade tests).
//
// Kept apart from harness.mjs, which must import only `node:` builtins (A17). playwright is a devDependency
// of web/ (since S5); server/ dropped its own in Phase 0 S8, so web/node_modules is the only place it comes from.

/** The playwright module, from web/node_modules. */
export async function loadPlaywright() {
  try {
    const pw = await import('playwright');
    return pw.chromium ? pw : pw.default;
  } catch (e) {
    if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
    throw new Error(`playwright is not installed in web/ (run: cd web && npm ci): ${e.message}`);
  }
}
