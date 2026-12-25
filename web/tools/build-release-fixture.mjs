#!/usr/bin/env node
// npm run build:release-fixture: the calc built as release 9.9.9 into web/dist-next/calc (Phase 0,
// .llm/phase0-workspace-design.md §4.4, amendments A2 and A6).
//
// The e2e release test serves it over the normal build to play a release to an installed page. It is built with
// the Vite CLI and `--outDir` on purpose: the service-worker plugin must write sw.js into the directory the CLI
// names (A2), never into web/dist/calc. It never writes web/dist (A6).
//
// Then:
//   - check-dist on dist-next with version 9.9.9;
//   - stability (D11): every data-* and three-* chunk has the same file name in dist/calc and dist-next/calc, so a
//     release that changes only code (here: only the version) re-downloads no data;
//   - dist/calc/sw.js still names the changelog head, not 9.9.9.
// Before the calc moves to web/apps/calc (Phase 0 S7) there is nothing to build: it says so and exits 0.
import { existsSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { checkDist } from './check-dist.mjs';
import { changelogHead } from './vite/version-plugin.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const VERSION = '9.9.9';
const CONFIG = join(WEB, 'apps', 'calc', 'vite.config.mjs');
const NEXT = join(WEB, 'dist-next', 'calc');
const CUR = join(WEB, 'dist', 'calc');

if (!existsSync(CONFIG)) {
  console.log('build-release-fixture: no web/apps/calc yet (moves in Phase 0 S7): nothing to build');
  process.exit(0);
}
rmSync(NEXT, { recursive: true, force: true });
const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
// --outDir is resolved against the Vite root (apps/calc/src): ../../../dist-next/calc = web/dist-next/calc
const r = spawnSync(process.execPath, [vite, 'build', '-c', 'apps/calc/vite.config.mjs', '--outDir', '../../../dist-next/calc'], {
  cwd: WEB, stdio: 'inherit', env: { ...process.env, W40K_VERSION_OVERRIDE: VERSION },
});
if (r.status !== 0) { console.error(`build-release-fixture: vite build exited ${r.status}`); process.exit(1); }

const { problems } = checkDist({ dist: join(WEB, 'dist-next'), apps: ['calc'], version: VERSION });
const fail = (m) => { problems.push(m); console.log(`CHECK-DIST FAIL ${m}`); };
const sw = existsSync(join(CUR, 'sw.js')) ? readFileSync(join(CUR, 'sw.js'), 'utf8') : null;
if (sw === null) console.log('build-release-fixture: no web/dist/calc (run npm run build first): stability check skipped');
else {
  if (!sw.includes(`const CACHE = 'w40k-calc-${changelogHead()}';`)) fail(`web/dist/calc/sw.js no longer names w40k-calc-${changelogHead()} (did the fixture build write into dist/? A2)`);
  const stable = (d) => readdirSync(join(d, 'assets')).filter(f => /^(data-|three-).*\.js$/.test(f)).sort();
  const a = stable(CUR), b = stable(NEXT);
  const onlyA = a.filter(f => !b.includes(f)), onlyB = b.filter(f => !a.includes(f));
  if (onlyA.length || onlyB.length) fail(`data/three chunk names changed between ${changelogHead()} and ${VERSION}: ${[...onlyA, '→', ...onlyB].join(' ')}`);
  else console.log(`check-dist ok: stability: ${a.length} data/three chunk names identical in dist/calc and dist-next/calc`);
}
console.log(problems.length ? `build-release-fixture: ${problems.length} problem(s)` : `build-release-fixture: PASS (web/dist-next/calc is release ${VERSION})`);
process.exitCode = problems.length ? 1 : 0;
