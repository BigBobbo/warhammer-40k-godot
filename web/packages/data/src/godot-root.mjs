// GODOT_DATA_ROOT (Phase 8 prep, .llm/phase8-godot-data-inventory.md): the one place web/ and server/ code should
// name the directory holding the Godot game's data files (armies, data/, deployment_zones, terrain_layouts, ...).
// Today it is the repo's 40k/; at the Phase 8 move (a human gate) it becomes the web mirror
// (web/packages/data/godot/, see web/tools/godot-data-sync.json) and every reader that adopted it follows with
// no edit. Node-only (build scripts, tests, tools): the browser bundles keep their Vite globs.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the Godot data root, with a trailing separator (today the repo's 40k/). */
export const GODOT_DATA_ROOT = fileURLToPath(new URL('../../../../40k/', import.meta.url));

/** An absolute path under GODOT_DATA_ROOT: godotDataPath('armies', 'orks.json'). */
export function godotDataPath(...parts) {
  return join(GODOT_DATA_ROOT, ...parts);
}
