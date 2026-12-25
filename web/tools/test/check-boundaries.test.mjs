// tools/check-boundaries.mjs (.llm/phase0-workspace-design.md §2.5, A14) on a fixture tree: every rule fires on
// its case, and the allowed cases (facades, app configs and e2e scripts importing web/tools, the changelog JSON,
// the builder's root-absolute index.html imports, comments) do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { checkBoundaries, specifiers } from '../check-boundaries.mjs';

function tree(files) {
  const repo = mkdtempSync(join(tmpdir(), 'w40k-boundaries-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), text);
  }
  return repo;
}

const FILES = {
  'server/public/js/vendor/three-calc.mjs': 'export const A = 1;\n',
  'server/public/js/builder/store.js': 'export const S = 1;\n',
  '40k/data/version_history.json': '{"releases":[{"version":"1.0.0"}]}\n',
  'web/tools/strangler-facades.json': '["packages/three-calc/index.mjs"]\n',
  'web/tools/vite/app-preset.mjs': 'export const appConfig = () => ({});\n',
  'web/tools/e2e/harness.mjs': 'export const H = 1;\n',
  // allowed
  'web/packages/three-calc/index.mjs': "export * from '../../../server/public/js/vendor/three-calc.mjs';\n",
  'web/packages/version/index.mjs': "import h from '../../../40k/data/version_history.json' with { type: 'json' };\nexport const V = h;\n",
  'web/packages/builder-core/src/api.js': "import { S } from './store.js';\nexport const api = S;\n",
  'web/packages/builder-core/src/store.js': 'export const S = 1;\n',
  'web/apps/calc/vite.config.mjs': "import { appConfig } from '../../tools/vite/app-preset.mjs';\nexport default appConfig();\n",
  'web/apps/calc/e2e/e2e-x.mjs': "import { H } from '../../../tools/e2e/harness.mjs';\nconsole.log(H);\n",
  'web/apps/calc/src/ok.mjs': "// import x from '../../terrain/src/b.mjs';\n/* import y from '/calc/z.mjs'; */\nimport { S } from '@w40k/builder-core/store';\nimport { A } from './local.mjs';\nconst w = () => import('./lazy.mjs');\nexport { S, A, w };\n",
  'web/apps/calc/src/local.mjs': 'export const A = 1;\n',
  'web/apps/calc/src/lazy.mjs': 'export const L = 1;\n',
  'web/apps/builder/src/index.html': "<script src=\"/js/parser.js\"></script>\n<script type=\"module\">\n  import('/js/builder/main.js');\n</script>\n",
  'web/apps/terrain/src/b.mjs': 'export const B = 1;\n',
  // violations
  'web/apps/calc/src/r1r4.mjs': "import { B } from '../../terrain/src/b.mjs';\nexport { B };\n",
  'web/apps/calc/src/r2.mjs': "export * from '/calc/board.mjs';\n",
  'web/packages/geo/src/r3.mjs': "import {\n  a,\n  b,\n} from '../../../apps/calc/src/local.mjs';\nimport '@w40k/app-calc';\nexport { a, b };\n",
  'web/apps/calc/src/r4.mjs': "const t = () => import('@w40k/app-terrain');\nexport { t };\n",
  'web/apps/calc/src/r5.mjs': "export const P = 'server/public/calc/x.mjs';\n",
  'web/apps/calc/src/r6.mjs': "import { S } from '../../../packages/builder-core/src/store.js';\nexport { S };\n",
  'web/apps/calc/src/r6legacy.mjs': "import { S } from '../../../../server/public/js/builder/store.js';\nexport { S };\n",
  'web/apps/calc/src/r1tools.mjs': "import { H } from '../../../tools/e2e/harness.mjs';\nexport { H };\n",
  // rule 1: what ships. A package entry at the package root ships (like @w40k/version index.mjs); its build script
  // and tests do not. An app's public/ ships.
  'web/packages/rootentry/index.mjs': "import { H } from '../../tools/e2e/harness.mjs';\nexport { H };\n",
  'web/packages/rootentry/lib/deep.mjs': "import { H } from '../../../tools/e2e/harness.mjs';\nexport { H };\n",
  'web/packages/rootentry/build.mjs': "import { H } from '../../tools/e2e/harness.mjs';\nconsole.log(H);\n",
  'web/packages/rootentry/vite.config.mjs': "import { appConfig } from '../../tools/vite/app-preset.mjs';\nexport default appConfig();\n",
  'web/packages/rootentry/test/a.test.mjs': "import { H } from '../../../tools/e2e/harness.mjs';\nconsole.log(H);\n",
  'web/apps/calc/public/pub.js': "import { H } from '../../../tools/e2e/harness.mjs';\nexport { H };\n",
  // rule 5 covers web/tools too: a tool may name server/public only if LEGACY_TREE_FILES lists it
  'web/tools/e2e/r5tool.mjs': "export const LEGACY = 'server/public';\n",
  'web/tools/e2e/build-stamp.mjs': "// hashes server/public while facades exist\nexport const S = 1;\n",
  'web/tools/e2e/upgrade/u.mjs': "// --legacy: a server/public tree of an installed release\nexport const U = 1;\n",
  'web/tools/test/check-boundaries.test.mjs': "// 'server/public' in the rule's own test\n",
};

test('specifiers: static, multi-line, dynamic, require; comments ignored', () => {
  const s = specifiers("// import a from 'x';\nimport {\n a,\n} from './a.mjs';\nexport * from \"./b.mjs\";\nimport('./c.mjs');\nrequire('./d.cjs');\n/* import e from './e.mjs' */\n").map(x => `${x.line}:${x.spec}`);
  assert.deepEqual(s.sort(), ['2:./a.mjs', '5:./b.mjs', '6:./c.mjs', '7:./d.cjs'].sort());
});

test('every rule fires on its case and nowhere else', () => {
  const repo = tree(FILES);
  try {
    const { violations } = checkBoundaries({ web: join(repo, 'web'), repo });
    const got = violations.map(v => `${v.rule} ${v.at.split(':')[0]}`).sort();
    assert.deepEqual(got, [
      '1 apps/calc/public/pub.js',
      '1 apps/calc/src/r1r4.mjs',
      '1 apps/calc/src/r1tools.mjs',
      '1 packages/rootentry/index.mjs',
      '1 packages/rootentry/lib/deep.mjs',
      '1 apps/calc/src/r6.mjs',
      '1 apps/calc/src/r6legacy.mjs',
      '1 packages/geo/src/r3.mjs',
      '2 apps/calc/src/r2.mjs',
      '3 packages/geo/src/r3.mjs',
      '3 packages/geo/src/r3.mjs',
      '4 apps/calc/src/r1r4.mjs',
      '4 apps/calc/src/r4.mjs',
      '5 apps/calc/src/r5.mjs',
      '5 apps/calc/src/r6legacy.mjs',
      '5 tools/e2e/r5tool.mjs',
      '6 apps/calc/src/r6.mjs',
      '6 apps/calc/src/r6legacy.mjs',
    ].sort());
    assert.ok(violations.find(v => v.at === 'packages/geo/src/r3.mjs:1'), 'line number of a multi-line import is its first line');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('rule 5: facades must be [] once server/public is gone, and must exist', () => {
  const files = Object.fromEntries(Object.entries(FILES).filter(([p]) => !p.startsWith('server/') && !/\/r\w+\.mjs$/.test(p)));
  files['web/tools/strangler-facades.json'] = '["packages/three-calc/index.mjs", "packages/nope/index.mjs"]\n';
  const repo = tree(files);
  try {
    const why = checkBoundaries({ web: join(repo, 'web'), repo }).violations.filter(v => v.rule === 5).map(v => v.why).join('\n');
    assert.match(why, /server\/public is gone, so the facade list must be \[\]/);
    assert.match(why, /lists packages\/nope\/index\.mjs, which does not exist/);
    // the until-S8 exemptions end with server/public; the legacy-release ones do not
    const at = checkBoundaries({ web: join(repo, 'web'), repo }).violations.filter(v => v.rule === 5).map(v => v.at.split(':')[0]);
    assert.ok(at.includes('tools/e2e/build-stamp.mjs'), 'build-stamp.mjs may name server/public only while it exists');
    assert.ok(!at.includes('tools/e2e/upgrade/u.mjs'), 'the upgrade e2e names a legacy release tree for good');
    assert.ok(!at.includes('tools/test/check-boundaries.test.mjs'));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('rule 5 scans every text file under web/, not only apps/, packages/ and tools/vite/', () => {
  const repo = tree({ ...FILES, 'web/tools/e2e/upgrade/u.mjs': 'export const U = 1;\n', 'web/tools/run-x.mjs': "const root = 'server/public';\n", 'web/eslint.config.js': "// ignore server/public\n", 'web/README.md': 'server/public is gone after S8\n' });
  try {
    const at = checkBoundaries({ web: join(repo, 'web'), repo }).violations.filter(v => v.rule === 5).map(v => v.at);
    assert.ok(at.includes('tools/run-x.mjs:1'));
    assert.ok(at.includes('eslint.config.js:1'));
    assert.ok(!at.some(a => a.startsWith('README.md')), 'Markdown docs are not scanned');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('the real web/ tree passes', () => {
  assert.deepEqual(checkBoundaries().violations, []);
});
