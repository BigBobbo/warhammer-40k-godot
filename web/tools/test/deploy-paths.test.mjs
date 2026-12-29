// .github/workflows/deploy-server.yml redeploys production only when a push touches one of its trigger paths, so a
// file the image build reads but no path covers changes production's build without a deploy (Phase 0 final audit:
// build-all.mjs, check-dist.mjs, the tsconfigs and the other workspaces' package.json were missed).
//
// The build's inputs, computed the way the image build reads them (server/Dockerfile, web stage: `npm ci` then
// `npm run build` in web/; an strace of exactly that over a copy of the .dockerignore'd context read no file
// outside this set):
//   - the e2e build stamp's inputs (tools/e2e/build-stamp.mjs stampInputs(): app sources and public files, the
//     packages but their tests, tools/vite, build-all.mjs, check-dist.mjs, package.json, package-lock.json, the
//     changelog), minus the two files only CI and the e2e runs read (listed below with the reason), and minus the
//     packages no app depends on (the stamp hashes every package; the apps' package.json dependencies, followed
//     through the packages' own, reach ai, board, builder-core, data, engine, geometry, sim, three-calc, ui-kit,
//     version and whatif: the calc's what-if bundles the engine, the sim and the AI since SIM 39998af73 — D2 in
//     .llm/whatif-ui-design.md, the one board of .llm/one-board-plan.md S6 — and the calc's board and live game
//     bundle @w40k/board and @w40k/ui-kit, C1 S3/S4/S6);
//   - every npm workspace's package.json (npm ci checks each against the lockfile);
//   - web/tsconfig.json, the tsconfig.json of every project it references, and the files they extend (Vite's
//     TypeScript transform resolves them);
//   - web/tools/data/** (generates the 40kdc RAW_DATA chunks the apps ship);
//   - the files the Dockerfile COPYs other than web/ (the relay), the Dockerfile and .dockerignore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stampInputs } from '../e2e/build-stamp.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const WEB = join(REPO, 'web');
const rel = (p) => relative(REPO, p).split(sep).join('/');
const walk = (d) => (!existsSync(d) ? [] : statSync(d).isFile() ? [d] : readdirSync(d, { withFileTypes: true }).flatMap(e => walk(join(d, e.name))));

// The Godot data directories the image copies for the game app (server/Dockerfile web stage).
const GODOT_DATA_DIRS = new Set(['40k/armies/', '40k/data/tutorials/']);

// stamp inputs the Dockerfile never reads
const NOT_IN_IMAGE = new Map([
  ['web/tools/build-release-fixture.mjs', 'the 9.9.9 release fixture (web/dist-next): CI build job and e2e only'],
  ['web/tools/strangler-facades.json', 'read by check-boundaries (npm run lint), not by the build'],
]);

/** The push trigger paths of deploy-server.yml (the list under on.push.paths). */
function deployPaths() {
  const lines = readFileSync(join(REPO, '.github', 'workflows', 'deploy-server.yml'), 'utf8').split('\n');
  const start = lines.findIndex(l => /^ {4}paths:\s*$/.test(l));
  assert.ok(start > 0, 'deploy-server.yml: on.push.paths not found');
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*#/.test(l)) continue;
    const m = /^ {6}- '([^']+)'\s*$/.exec(l);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
}

// GitHub's path filter globs: ** matches across '/', * within one segment
const globRe = (g) => new RegExp('^' + g.split('**').map(p => p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');

function tsconfigClosure(file, seen = new Set()) {
  if (seen.has(file) || !existsSync(file)) return seen;
  seen.add(file);
  // the tsconfigs here are plain JSON (no comments)
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  if (cfg.extends) tsconfigClosure(resolve(dirname(file), cfg.extends), seen);
  for (const r of cfg.references ?? []) {
    const p = resolve(dirname(file), r.path);
    tsconfigClosure(p.endsWith('.json') ? p : join(p, 'tsconfig.json'), seen);
  }
  return seen;
}

/** The web/packages/<dir> names the apps depend on, directly or through other packages (package.json dependencies). */
export function appPackages() {
  const byName = new Map();
  for (const d of readdirSync(join(WEB, 'packages'), { withFileTypes: true })) {
    const pj = join(WEB, 'packages', d.name, 'package.json');
    if (d.isDirectory() && existsSync(pj)) byName.set(JSON.parse(readFileSync(pj, 'utf8')).name, d.name);
  }
  const deps = (pj) => { const p = JSON.parse(readFileSync(pj, 'utf8')); return Object.keys({ ...p.dependencies, ...p.peerDependencies, ...p.optionalDependencies }); };
  const seen = new Set();
  const queue = readdirSync(join(WEB, 'apps')).filter(a => existsSync(join(WEB, 'apps', a, 'package.json'))).flatMap(a => deps(join(WEB, 'apps', a, 'package.json')));
  while (queue.length) {
    const dir = byName.get(queue.shift());
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    queue.push(...deps(join(WEB, 'packages', dir, 'package.json')));
  }
  return seen;
}

function imageInputs() {
  const pkgs = appPackages();
  const files = new Set(stampInputs().map(rel).filter(f => !NOT_IN_IMAGE.has(f))
    .filter(f => { const m = /^web\/packages\/([^/]+)\//.exec(f); return !m || pkgs.has(m[1]); }));
  for (const ws of JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8')).workspaces) {
    const [parent, star] = ws.split('/');
    assert.equal(star, '*', `workspace glob ${ws}: only <dir>/* is handled here`);
    for (const d of readdirSync(join(WEB, parent), { withFileTypes: true })) {
      if (d.isDirectory() && existsSync(join(WEB, parent, d.name, 'package.json'))) files.add(`web/${parent}/${d.name}/package.json`);
    }
  }
  for (const f of tsconfigClosure(join(WEB, 'tsconfig.json'))) files.add(rel(f));
  for (const f of walk(join(WEB, 'tools', 'data'))) files.add(rel(f));
  // the Dockerfile's COPY sources from the context (not --from=<stage>); web/ is the one directory, its files are the above
  const docker = readFileSync(join(REPO, 'server', 'Dockerfile'), 'utf8');
  for (const m of docker.matchAll(/^COPY\s+(?!--from)(.+)$/gm)) {
    const srcs = m[1].trim().split(/\s+/).slice(0, -1);
    for (const s of srcs) {
      // web/ is the one directory whose files are the above; the game app's Godot data directories (army lists,
      // tutorial lessons and fixtures; shipped 2026-12-25) are read whole.
      if (s === 'web/') continue;
      if (s.endsWith('/')) {
        assert.ok(GODOT_DATA_DIRS.has(s), `server/Dockerfile copies the directory ${s}: add its inputs to this test and to deploy-server.yml`);
        for (const f of walk(join(REPO, s))) if (!/\.(import|uid)$/.test(f)) files.add(rel(f));
      } else files.add(s);
    }
  }
  files.add('server/Dockerfile');
  files.add('.dockerignore');
  return [...files].sort();
}

test('every file the image build reads is under a deploy-server.yml trigger path', () => {
  const pats = deployPaths().map(p => [p, globRe(p)]);
  const inputs = imageInputs();
  assert.ok(inputs.length > 100, `only ${inputs.length} inputs found`);
  for (const must of ['40k/armies/orks.json', 'web/tools/build-all.mjs', 'web/tools/check-dist.mjs', 'web/tsconfig.json', 'web/tsconfig.base.json', 'web/packages/engine/package.json', 'web/packages/data/src/40kdc/chunks/_meta.json', 'server/relay-server.js', '40k/data/version_history.json']) {
    assert.ok(inputs.includes(must), `${must} is not among the computed inputs`);
  }
  const uncovered = inputs.filter(f => !pats.some(([, re]) => re.test(f)));
  assert.deepEqual(uncovered, [], `read by the image build but no deploy-server.yml path covers them:\n  ${uncovered.join('\n  ')}`);
});

// A20, rewritten when the calc's what-if started bundling the engine, the sim and the AI (SIM 39998af73; D2 in
// .llm/whatif-ui-design.md, the one board of .llm/one-board-plan.md S6): only the packages the production apps bundle
// trigger a deploy. Every other package, the spikes and the e2e tooling stay out, so their commits do not redeploy.
test('deploy-server.yml covers web/tools/data/** and triggers on the packages the apps bundle only, not on spike or e2e sources (A20)', () => {
  const pats = deployPaths();
  for (const p of ['web/tools/build-all.mjs', 'web/tools/check-dist.mjs', 'web/tools/data/**']) assert.ok(pats.includes(p), p);
  const res = pats.map(globRe);
  const bundled = appPackages();
  const pkgSources = readdirSync(join(WEB, 'packages'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => `web/packages/${d.name}/src/index.ts`);
  for (const f of [...pkgSources, 'web/spikes/pixi-board/src/main.ts', 'web/tools/e2e/harness.mjs', 'web/apps/calc/src/app.js']) {
    const hit = res.some(re => re.test(f));
    const pkg = /^web\/packages\/([^/]+)\//.exec(f)?.[1];
    assert.equal(hit, f.startsWith('web/apps/') || (pkg !== undefined && bundled.has(pkg)), `${f}: ${hit ? 'triggers' : 'does not trigger'} a deploy`);
  }
  assert.ok(res.some(re => re.test('web/packages/engine/src/index.ts')), 'the engine (bundled by the calc) triggers a deploy');
});

// The calc's what-if runs the engine, the sim and the AI in the browser (SIM 39998af73; D2 in .llm/whatif-ui-design.md,
// the one board of .llm/one-board-plan.md S6): those packages are in the image now. The calc also draws its map with
// @w40k/board (svg-map, layers; one-board S3/S4, C1 34d8bfad3) and plays the live game on its BoardUI, which brings
// @w40k/ui-kit (C1 S6 2fca9215d). The game app (/game/, shipped 2026-12-25 with the user's go-ahead) adds @w40k/net
// (online rooms over the relay) and @w40k/tutorial, and @w40k/new-ai (the "New AI" seat, .llm/new-ai-build-plan.md). A package no production app imports (the spikes, and game-test:
// the game's window.__game test host, built only with VITE_W40K_TEST_HOOK=1) is not.
test('the apps depend on ai, board, builder-core, data, engine, geometry, net, new-ai, sim, three-calc, tutorial, ui-kit, version and whatif (the calc\'s board and what-if, the game app; nothing else)', () => {
  assert.deepEqual([...appPackages()].sort(), ['ai', 'board', 'builder-core', 'data', 'engine', 'geometry', 'net', 'new-ai', 'sim', 'three-calc', 'tutorial', 'ui-kit', 'version', 'whatif']);
});

test('the glob matcher follows GitHub path filters', () => {
  assert.ok(globRe('web/packages/*/package.json').test('web/packages/ai/package.json'));
  assert.ok(!globRe('web/packages/*/package.json').test('web/packages/ai/src/package.json'));
  assert.ok(globRe('web/tools/data/**').test('web/tools/data/split-40kdc.mjs'));
  assert.ok(!globRe('web/tools/build-all.mjs').test('web/tools/build-allXmjs'));
});
