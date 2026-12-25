// Vite plugin: writes the app's service worker, sw.js, after the build (Phase 0, .llm/phase0-workspace-design.md
// §4.1, D4). It fills sw-template.js (today's hand-written calc/terrain sw.js logic) with
//   const CACHE = 'w40k-<app>-<version>';
//   const SHELL = [
//     './',
//     './assets/app-CsenrNLJ.js',
//     …
//   ];
// exactly in that shape: one CACHE literal on one line, one single-quoted SHELL entry per line (the e2e tests
// grep the literal and parse the entries). SHELL = './' + every file the build wrote under the app's outDir,
// sorted, except sw.js and *.map, and except the app's LAZY files.
//
// LAZY (`const LAZY = [ … ];`, the same one-entry-per-line shape, empty for most apps): the files matching the app's
// swLazy names (tools/vite/apps.mjs; ./assets/<name>-<hash>.<ext>). Not downloaded at install: cached on first use,
// and copied over from an older version's cache when unchanged.
//
// (A2) The output directory is the RESOLVED one (configResolved → build.outDir), never a value captured when the
// config was written: `vite build --outDir …/dist-next/calc` (the release fixture) and build-all.mjs (which builds
// into dist.tmp/) must get their sw.js in the directory they actually wrote.
//
// PWA_KILLSWITCH=<app> (passed in as `killswitch`) writes killswitch-sw.js at sw.js instead (§4.2).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVersion } from './version-plugin.mjs';

const TEMPLATE = fileURLToPath(new URL('./sw-template.js', import.meta.url));
const KILLSWITCH = fileURLToPath(new URL('./killswitch-sw.js', import.meta.url));
const TITLES = { calc: 'the Combat Calc', terrain: 'Terrain Setup' };

/** Every file under dir, as './a/b' paths relative to dir, sorted (code-unit order). */
export function listFiles(dir) {
  const out = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push('./' + relative(dir, p).split(sep).join('/'));
    }
  })(dir);
  return out.sort();
}

/** The SHELL list for an app's built directory: './' plus every file except sw.js and source maps. */
export function shellFor(outDir) {
  return ['./', ...listFiles(outDir).filter(f => f !== './sw.js' && !f.endsWith('.map'))];
}

/** Does './assets/<file>' carry one of the swLazy names (the part before the content hash)? */
export function isLazyAsset(f, names) {
  const m = /^\.\/assets\/(.+)-[\w-]{8}\.[a-z0-9]+$/.exec(f);
  return !!m && names.includes(m[1]);
}

/**
 * Split an app's files into SHELL (precached) and LAZY (cached on first use) by its swLazy names. Every name must
 * match at least one file: a renamed chunk would otherwise be precached again without anyone noticing.
 */
export function splitShell(files, names = []) {
  const lazy = files.filter(f => isLazyAsset(f, names));
  const missing = names.filter(n => !lazy.some(f => isLazyAsset(f, [n])));
  if (missing.length) throw new Error(`sw-plugin: swLazy name(s) ${missing.join(', ')} match no ./assets/<name>-<hash> file`);
  return { shell: files.filter(f => !lazy.includes(f)), lazy };
}

/** The sw.js text for an app: the template filled with its cache name and SHELL. */
export function renderServiceWorker({ app, version, shell, lazy = [] }) {
  if (!/^[a-z][a-z0-9-]*$/.test(app)) throw new Error(`sw-plugin: bad app id ${JSON.stringify(app)}`);
  for (const u of lazy) {
    if (!/^\.\/assets\/[^'\\\n\r]+$/.test(u)) throw new Error(`sw-plugin: LAZY entry ${JSON.stringify(u)} must be a ./assets/ file`);
    if (shell.includes(u)) throw new Error(`sw-plugin: ${u} is in both SHELL and LAZY`);
  }
  for (const u of shell) {
    // the entries are written single-quoted and parsed back by a quote regex: refuse anything that would break that
    if (/['\\\n\r]/.test(u)) throw new Error(`sw-plugin: SHELL entry ${JSON.stringify(u)} cannot be written single-quoted`);
    if (u.startsWith('/')) throw new Error(`sw-plugin: SHELL entry ${u} must be relative to the app (no leading '/')`);
  }
  const tpl = readFileSync(TEMPLATE, 'utf8');
  const shellLine = "const SHELL = ['__W40K_SHELL__'];";
  const lazyLine = "const LAZY = ['__W40K_LAZY__'];";
  if (!tpl.includes(shellLine)) throw new Error(`sw-plugin: ${TEMPLATE} lost its line ${shellLine}`);
  if (!tpl.includes(lazyLine)) throw new Error(`sw-plugin: ${TEMPLATE} lost its line ${lazyLine}`);
  return tpl
    .replace(shellLine, () => ['const SHELL = [', ...shell.map(u => `  '${u}',`), '];'].join('\n'))
    .replace(lazyLine, () => ['const LAZY = [', ...lazy.map(u => `  '${u}',`), '];'].join('\n'))
    .replaceAll('__W40K_CACHE__', `w40k-${app}-${version}`)
    .replaceAll('__W40K_TITLE__', TITLES[app] || app)
    .replaceAll('__W40K_APP__', app);
}

export function renderKillswitch({ app, version }) {
  return readFileSync(KILLSWITCH, 'utf8')
    .replaceAll('__W40K_CACHE__', `w40k-${app}-${version}`)
    .replaceAll('__W40K_APP__', app);
}

export function swPlugin({ app, lazy: lazyNames = [], killswitch = false } = {}) {
  let outDir = null;
  let written = false;
  return {
    name: 'w40k-sw',
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    writeBundle() {
      written = true;
    },
    // closeBundle: after Vite has written the chunks AND copied publicDir, so the listing is the whole app
    closeBundle: {
      order: 'post',
      sequential: true,
      handler() {
        if (!written) return; // the build failed before writing: Vite reports why
        if (!outDir || !existsSync(outDir)) throw new Error(`sw-plugin: output directory ${outDir} was not written`);
        const version = buildVersion();
        const target = join(outDir, 'sw.js');
        if (killswitch) {
          writeFileSync(target, renderKillswitch({ app, version }));
          console.error(`[w40k-sw] ${app}: KILL SWITCH written to ${target} (PWA_KILLSWITCH=${app})`);
          return;
        }
        const { shell, lazy } = splitShell(shellFor(outDir), lazyNames);
        writeFileSync(target, renderServiceWorker({ app, version, shell, lazy }));
        console.error(`[w40k-sw] ${app}: ${target} cache w40k-${app}-${version}, SHELL ${shell.length} entries, LAZY ${lazy.length}`);
      },
    },
  };
}
