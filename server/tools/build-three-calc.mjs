// Builds /js/vendor/three-calc.mjs: the parts of Three.js the Combat Calc's 3D Board (public/calc/view3d.mjs) and
// live AR (arview.mjs) and Terrain Setup's live AR guide (web/apps/terrain/src/arguide.mjs, through @w40k/three-calc)
// use, as one minified ES module (tree-shaken: ~590 KB, ~150 KB gzipped), so the apps stay offline-able and load no
// CDN. Three.js is MIT licensed (public/js/vendor/three-LICENSE.txt).
//
// Run (needs network for npx): cd server && node tools/build-three-calc.mjs
// The exports are the names view3d.mjs, arview.mjs and arguide.mjs import from it (as '/js/vendor/three-calc.mjs' or
// as '@w40k/three-calc'): add one there, then run this again. (Phase 0 S7 moves this script to
// web/packages/three-calc/build.mjs.)
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, copyFileSync, statSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const THREE_VERSION = '0.187.0';
const ESBUILD_VERSION = '0.25.10';
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'js', 'vendor', 'three-calc.mjs');

// the names view3d.mjs, arview.mjs and the Terrain Setup's live AR guide (arguide.mjs, moved to web/apps/terrain in
// Phase 0 S6) import
const importers = [join(here, '..', 'public', 'calc', 'view3d.mjs'), join(here, '..', 'public', 'calc', 'arview.mjs'),
  join(here, '..', '..', 'web', 'apps', 'terrain', 'src', 'arguide.mjs')];
const names = [...new Set(importers.flatMap(f => (readFileSync(f, 'utf8').match(/import \{([^}]+)\} from '(?:\/js\/vendor\/three-calc\.mjs|@w40k\/three-calc)'/)?.[1] ?? '')
  .split(',').map(s => s.trim()).filter(Boolean)))];
const core = names.filter(n => n !== 'OrbitControls');

const dir = mkdtempSync(join(tmpdir(), 'three-calc-'));
execFileSync('npm', ['init', '-y'], { cwd: dir, stdio: 'ignore' });
execFileSync('npm', ['install', '--no-audit', '--no-fund', `three@${THREE_VERSION}`, `esbuild@${ESBUILD_VERSION}`], { cwd: dir, stdio: 'inherit' });
writeFileSync(join(dir, 'entry.mjs'), `export { ${core.join(', ')} } from 'three';\nexport { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';\n`);
execFileSync(join(dir, 'node_modules', '.bin', 'esbuild'), ['entry.mjs', '--bundle', '--format=esm', '--minify', '--legal-comments=none', `--banner:js=/* three.js r${THREE_VERSION.split('.')[1]} (MIT, threejs.org) — parts used by /calc/view3d.mjs and arview.mjs; built by server/tools/build-three-calc.mjs */`, `--outfile=${out}`], { cwd: dir, stdio: 'inherit' });
copyFileSync(join(dir, 'node_modules', 'three', 'LICENSE'), join(dirname(out), 'three-LICENSE.txt'));
console.log(`wrote ${out}: ${Math.round(statSync(out).size / 1024)} KB, ${names.length} exports`);
