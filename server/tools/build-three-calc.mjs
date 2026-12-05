// Builds /js/vendor/three-calc.mjs: the parts of Three.js the Combat Calc's 3D Board (public/calc/view3d.mjs), its
// miniatures (models3d.mjs: the GLB model kits, and the player's own OBJ / STL / GLB models) and live AR (arview.mjs) use, as one minified ES module (tree-shaken:
// ~700 KB, ~175 KB gzipped), so the app stays offline-able and loads no CDN. Three.js is MIT licensed
// (public/js/vendor/three-LICENSE.txt); so is meshoptimizer, whose MeshoptDecoder (from three's examples/jsm/libs)
// is in the bundle too (public/js/vendor/meshoptimizer-LICENSE.txt, its notice taken from that file).
//
// Run (needs network for npx): cd server && node tools/build-three-calc.mjs
// The exports are the names view3d.mjs, models3d.mjs and arview.mjs import from it: add one there, then run this again.
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, copyFileSync, statSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const THREE_VERSION = '0.187.0';
const ESBUILD_VERSION = '0.25.10';
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'js', 'vendor', 'three-calc.mjs');

// the names view3d.mjs, models3d.mjs and arview.mjs import
const FILES = ['view3d.mjs', 'models3d.mjs', 'arview.mjs'];
// the names that are not in three's core: the add-on module each comes from
const ADDONS = {
  OrbitControls: 'three/examples/jsm/controls/OrbitControls.js',
  GLTFLoader: 'three/examples/jsm/loaders/GLTFLoader.js',
  OBJLoader: 'three/examples/jsm/loaders/OBJLoader.js',
  STLLoader: 'three/examples/jsm/loaders/STLLoader.js',
  RoomEnvironment: 'three/examples/jsm/environments/RoomEnvironment.js',
  MeshoptDecoder: 'three/examples/jsm/libs/meshopt_decoder.module.js',
};
const names = [...new Set(FILES.flatMap(f => (readFileSync(join(here, '..', 'public', 'calc', f), 'utf8').match(/import \{([^}]+)\} from '\/js\/vendor\/three-calc\.mjs'/)?.[1] ?? '')
  .split(',').map(s => s.trim()).filter(Boolean)))];
const core = names.filter(n => !ADDONS[n]);

const dir = mkdtempSync(join(tmpdir(), 'three-calc-'));
execFileSync('npm', ['init', '-y'], { cwd: dir, stdio: 'ignore' });
execFileSync('npm', ['install', '--no-audit', '--no-fund', `three@${THREE_VERSION}`, `esbuild@${ESBUILD_VERSION}`], { cwd: dir, stdio: 'inherit' });
writeFileSync(join(dir, 'entry.mjs'), `export { ${core.join(', ')} } from 'three';\n${names.filter(n => ADDONS[n]).map(n => `export { ${n} } from '${ADDONS[n]}';`).join('\n')}\n`);
const meshopt = names.includes('MeshoptDecoder');
const banner = `/* three.js r${THREE_VERSION.split('.')[1]} (MIT, threejs.org)${meshopt ? ' and meshoptimizer\'s MeshoptDecoder (MIT, Arseny Kapoulkine)' : ''} — parts used by /calc/view3d.mjs, models3d.mjs and arview.mjs; licences in three-LICENSE.txt${meshopt ? ' and meshoptimizer-LICENSE.txt' : ''}; built by server/tools/build-three-calc.mjs */`;
execFileSync(join(dir, 'node_modules', '.bin', 'esbuild'), ['entry.mjs', '--bundle', '--format=esm', '--minify', '--legal-comments=none', `--banner:js=${banner}`, `--outfile=${out}`], { cwd: dir, stdio: 'inherit' });
copyFileSync(join(dir, 'node_modules', 'three', 'LICENSE'), join(dirname(out), 'three-LICENSE.txt'));
if (meshopt) {
  // meshoptimizer's notice: the decoder's own header ("// This file is part of meshoptimizer library and is
  // distributed under the terms of MIT License. // Copyright (C) ..."), with the MIT licence text it names
  const head = readFileSync(join(dir, 'node_modules', ADDONS.MeshoptDecoder), 'utf8').split('\n').slice(0, 2).map(l => l.replace(/^\/\/\s*/, '').trim());
  const copyright = head.find(l => /^Copyright/.test(l));
  if (!/meshoptimizer/.test(head[0]) || !copyright) throw new Error(`meshopt_decoder.module.js: no licence header found (${head.join(' | ')})`);
  writeFileSync(join(dirname(out), 'meshoptimizer-LICENSE.txt'), `meshoptimizer (https://github.com/zeux/meshoptimizer): MeshoptDecoder, bundled in three-calc.mjs
(from three.js examples/jsm/libs/meshopt_decoder.module.js: "${head[0]}")

MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`);
}
console.log(`wrote ${out}: ${Math.round(statSync(out).size / 1024)} KB, ${names.length} exports`);
