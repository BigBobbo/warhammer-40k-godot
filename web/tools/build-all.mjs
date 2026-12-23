#!/usr/bin/env node
// npm run build: one Vite build per app into web/dist, then check-dist (Phase 0, .llm/phase0-workspace-design.md
// §1, §3.2, D1).
//
// Order: builder ('/', must not wipe the others) → calc ('/calc/') → terrain ('/terrain/') → game ('/game/'); only the apps that
// exist (web/apps/<id>/vite.config.mjs). With no app yet, dist/ is created empty and check-dist passes vacuously.
//
// The build goes into dist.tmp/ and, once check-dist passes on it, is renamed over dist/: a relay that is already
// serving web/dist never sees a half-written tree (A15). On a failure dist/ is left as it was and dist.tmp/ is kept
// for inspection. The service-worker plugin and check-dist read the directory actually written (A2).
//
//   node tools/build-all.mjs
//
// W40K_VERSION_OVERRIDE is refused here: dist/ always carries the changelog head (the 9.9.9 release fixture is
// npm run build:release-fixture, into dist-next/).
import { existsSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { APPS } from './vite/apps.mjs';
import { checkDist } from './check-dist.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(WEB, 'dist');
const TMP = join(WEB, 'dist.tmp');
const OLD = join(WEB, 'dist.old');

export async function buildAll() {
  if (process.env.W40K_VERSION_OVERRIDE) {
    throw new Error(`build-all: W40K_VERSION_OVERRIDE=${process.env.W40K_VERSION_OVERRIDE} is set; dist/ must carry the changelog head. Unset it (the release fixture is npm run build:release-fixture).`);
  }
  // Rolldown prints each module's path, relative to the working directory, into the chunk (// apps/calc/src/x.mjs),
  // so the chunk hashes depend on it: always build from web/, as npm run build, Docker and CI do, or a data chunk
  // would get a new file name (and be re-downloaded) only because the build ran from another directory.
  process.chdir(WEB);
  const apps = APPS.filter(a => existsSync(join(WEB, 'apps', a.id, 'vite.config.mjs')));
  const t0 = performance.now();
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  console.log(`build-all: ${apps.length ? apps.map(a => a.id).join(' → ') : 'no apps yet (web/apps/*/vite.config.mjs): empty dist'}`);
  if (apps.length) {
    const { build } = await import('vite');
    for (const app of apps) {
      const t = performance.now();
      const outDir = app.outSub ? join(TMP, app.outSub) : TMP;
      await build({ configFile: join(WEB, 'apps', app.id, 'vite.config.mjs'), build: { outDir }, logLevel: process.env.VITE_LOG_LEVEL || 'info' });
      console.log(`build-all: ${app.id} built into ${outDir} in ${((performance.now() - t) / 1000).toFixed(2)} s`);
    }
  }
  const { problems } = checkDist({ dist: TMP, apps: apps.map(a => a.id), writePrecache: true });
  if (problems.length) {
    console.error(`build-all: check-dist failed (${problems.length}); web/dist left unchanged, the failed build is in ${TMP}`);
    return { ok: false, problems };
  }
  // swap: dist → dist.old, dist.tmp → dist, drop dist.old (the gap between the two renames is two syscalls)
  rmSync(OLD, { recursive: true, force: true });
  if (existsSync(DIST)) renameSync(DIST, OLD);
  renameSync(TMP, DIST);
  rmSync(OLD, { recursive: true, force: true });
  console.log(`build-all: web/dist ready in ${((performance.now() - t0) / 1000).toFixed(2)} s`);
  return { ok: true, problems: [] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  buildAll().then(r => { process.exitCode = r.ok ? 0 : 1; }, (e) => { console.error(e.stack || e.message); process.exitCode = 1; });
}
