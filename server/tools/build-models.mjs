// Builds the 3D Board's model kits (public/calc/models/): runs each kit's Blender script (tools/blender/*_kit.py), then
// compresses its GLB with glTF-Transform (meshopt: quantised and packed, about a third of the size; three's GLTFLoader
// decodes it with MeshoptDecoder, which is in /js/vendor/three-calc.mjs). The kit's manifest (<kit>-kit.mjs: which
// datasheet uses which model, each model's size) is copied next to it.
//
// Run (needs Blender 4.2+ and network for npx):
//   cd server && BLENDER=/path/to/blender node tools/build-models.mjs [--preview DIR]
// --preview DIR also renders each kit's models in rows with Cycles (DIR/<kit>.png), to check the shapes.
import { execFileSync } from 'child_process';
import { mkdtempSync, copyFileSync, readdirSync, statSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const GLTF_TRANSFORM_VERSION = '4.5.1';
const KITS = ['custodes'];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'calc', 'models');
const blender = process.env.BLENDER || 'blender';
const pi = process.argv.indexOf('--preview');
const previewDir = pi > 0 ? process.argv[pi + 1] : null;

mkdirSync(out, { recursive: true });
const raw = mkdtempSync(join(tmpdir(), 'calc-models-'));
for (const kit of KITS) {
  // (--python-exit-code: a kit script that fails stops the build here, not later at a missing GLB)
  const a = ['-b', '--factory-startup', '--python-exit-code', '1', '--python', join(here, 'blender', `${kit}_kit.py`), '--', '--out', raw];
  if (previewDir) { mkdirSync(previewDir, { recursive: true }); a.push('--preview', join(previewDir, `${kit}.png`)); }
  execFileSync(blender, a, { stdio: 'inherit' });
}

const gt = mkdtempSync(join(tmpdir(), 'gltf-transform-'));
execFileSync('npm', ['init', '-y'], { cwd: gt, stdio: 'ignore' });
execFileSync('npm', ['install', '--no-audit', '--no-fund', `@gltf-transform/cli@${GLTF_TRANSFORM_VERSION}`], { cwd: gt, stdio: 'inherit' });
for (const kit of KITS) {
  const src = join(raw, `${kit}.glb`), dst = join(out, `${kit}.glb`);
  execFileSync(join(gt, 'node_modules', '.bin', 'gltf-transform'), ['meshopt', src, dst], { stdio: 'inherit' });
  copyFileSync(join(raw, `${kit}-kit.mjs`), join(out, `${kit}-kit.mjs`));
  console.log(`wrote ${dst}: ${Math.round(statSync(src).size / 1024)} KB → ${Math.round(statSync(dst).size / 1024)} KB`);
}
console.log(`models: ${readdirSync(out).join(', ')}`);
