#!/usr/bin/env node
// Import-boundary rules for web/apps and web/packages (Phase 0, .llm/phase0-workspace-design.md §2.5, A14).
// Part of `npm run lint`. A regex over import specifiers (static and dynamic import, export … from, require):
//
//   1. a relative import that leaves its app or package root (web/apps/<a>/, web/packages/<p>/);
//   2. an absolute '/js/' or '/calc/' module specifier in a JS/TS module (the builder's index.html keeps its
//      root-absolute imports: they resolve inside its own Vite root);
//   3. a package importing from an app (a path into web/apps/, or @w40k/app-*);
//   4. an app importing another app (a path into another web/apps/<b>/, or @w40k/app-<b>);
//   5. the string "server/public" in any file under web/ (code, HTML, JSON, CSS, manifests; not Markdown), except in
//      - the files listed in web/tools/strangler-facades.json. Once server/public is gone (Phase 0 S8) that list
//        must be [] and this check fails otherwise;
//      - LEGACY_TREE_FILES below: tools that read the working tree's server/public until S8 (exempt only while it
//        exists), and tools that handle a LEGACY RELEASE's tree (web/tools/legacy-ref.txt; that layout is
//        server/public for good), plus this rule's own source and test;
//   6. a relative import of a builder-core module (packages/builder-core, or the legacy
//      server/public/js/{builder/{store,importers,api}.js, lib/{gameformat,dckit,data-patches,detachment-rules,
//      enhancement-rules}.mjs}) from outside builder-core: a page must load store.js through exactly ONE
//      specifier, @w40k/builder-core/<name> (D1: one module instance per app).
// Rule 1 allows, besides its own root:
//   - 40k/data/version_history.json, the one version source @w40k/version imports as JSON (D5);
//   - web/tools/** from files that do not ship (vite.config.mjs imports tools/vite/app-preset.mjs, e2e scripts
//     import tools/e2e/harness.mjs). What ships (shipsFrom()): in an app, src/ (the Vite root) and public/; in a
//     package, every file except its test/, tests/, e2e/, fixtures/, scripts/, bench/ and tools/ dirs and its
//     root-level build.mjs, *.config.* and tsconfig*.json. A package's entry may sit at its root (@w40k/version
//     index.mjs, @w40k/three-calc index.mjs), so "under src/" is not the test for a package.
// (A14) The facade files forward into server/public with a relative import that leaves their package: the
// allow-list exempts them from rules 1, 5 and 6.
//
//   node tools/check-boundaries.mjs [--root DIR]     (DIR: the web/ directory to check; default this web/)
// Exit 0 = no violation; 1 = violations (each printed as "BOUNDARY rule <n> file:line 'spec': why").
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-next', 'dist.tmp', 'dist.old', 'test-results', 'screenshots', '.build']);
const CODE = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
const TEXT = new Set([...CODE, '.html', '.json', '.css', '.webmanifest']);
const BUILDER_CORE_LEGACY = /server[\\/]public[\\/]js[\\/](builder[\\/](store|importers|api)\.js|lib[\\/](gameformat|dckit|data-patches|detachment-rules|enhancement-rules)\.mjs)$/;

function files(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) files(join(dir, e.name), out); }
    else if (TEXT.has(extname(e.name))) out.push(join(dir, e.name));
  }
  return out;
}

// Rule 5 exemptions besides the facades (paths relative to web/; a trailing /** covers a directory). `until: 'S8'`
// entries read the working tree's server/public and are exempt only while it exists; `until: null` entries name
// a legacy release's tree (or the rule itself) for good.
export const LEGACY_TREE_FILES = [
  { path: 'tools/check-boundaries.mjs', until: null, why: 'rule 5 itself' },
  { path: 'tools/test/check-boundaries.test.mjs', until: null, why: 'rule 5 test fixtures' },
  { path: 'tools/e2e/upgrade/**', until: null, why: 'serves an installed legacy release (a server/public tree from legacy-ref.txt) before the upgrade' },
  { path: 'tools/url-inventory.mjs', until: null, why: 'old vs new URL inventory: the old side is a legacy release tree' },
  { path: 'tools/parity-shots.mjs', until: null, why: 'legacy ref vs new dist screenshots' },
  { path: 'tools/e2e/build-stamp.mjs', until: 'S8', why: 'hashes server/public while strangler facades forward into it (A15)' },
  { path: 'tools/calc-first-load.mjs', until: 'S8', why: 'the S0 first-load baseline boots the relay on server/public' },
];

/** The LEGACY_TREE_FILES entry exempting `rel` (a web/-relative path with / separators), or null. */
export function legacyTreeEntry(rel, { publicExists = true } = {}) {
  return LEGACY_TREE_FILES.find(e => (e.until === null || publicExists)
    && (e.path.endsWith('/**') ? rel.startsWith(e.path.slice(0, -2)) : rel === e.path)) || null;
}

const NON_SHIPPING_DIRS = new Set(['test', 'tests', 'e2e', 'fixtures', 'scripts', 'bench', 'tools']);
const NON_SHIPPING_ROOT_FILE = /^(build\.mjs|.*\.config\.[cm]?[jt]s|tsconfig.*\.json)$/;

/** Whether `file` ships in owner's bundle (rule 1: a non-shipping file may import web/tools/**). */
export function shipsFrom(file, owner) {
  const parts = relative(owner.root, file).split(sep);
  if (owner.kind === 'app') return parts[0] === 'src' || parts[0] === 'public';
  if (parts.slice(0, -1).some(d => NON_SHIPPING_DIRS.has(d))) return false;
  return !(parts.length === 1 && NON_SHIPPING_ROOT_FILE.test(parts[0]));
}

/** Block comments and whole-line // comments blanked (newlines kept, so line numbers stay right). */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, (m) => ' '.repeat(m.length));
}

/** [{ spec, line }] of the import specifiers in a module or HTML file. */
export function specifiers(text) {
  const t = stripComments(text);
  const out = [];
  const lineAt = (i) => t.slice(0, i).split('\n').length;
  const res = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]*?\s+from\s*)?(['"])([^'"\n]+)\1/g,
    /\bimport\(\s*(['"])([^'"\n]+)\1\s*[,)]/g,
    /\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  ];
  for (const re of res) for (const m of t.matchAll(re)) out.push({ spec: m[2], line: lineAt(m.index) });
  return out;
}

export function checkBoundaries({ web = fileURLToPath(new URL('..', import.meta.url)), repo = resolve(web, '..') } = {}) {
  const violations = [];
  const facadesFile = join(web, 'tools', 'strangler-facades.json');
  let facades = [];
  if (existsSync(facadesFile)) {
    try { facades = JSON.parse(readFileSync(facadesFile, 'utf8')); } catch (e) { violations.push({ rule: 5, at: 'tools/strangler-facades.json', why: `not JSON: ${e.message}` }); }
  }
  if (!Array.isArray(facades)) { violations.push({ rule: 5, at: 'tools/strangler-facades.json', why: 'must be a JSON array of paths relative to web/' }); facades = []; }
  const facadeSet = new Set(facades.map(f => resolve(web, f)));
  for (const f of facades) if (!existsSync(resolve(web, f))) violations.push({ rule: 5, at: 'tools/strangler-facades.json', why: `lists ${f}, which does not exist` });
  if (!existsSync(join(repo, 'server', 'public')) && facades.length) {
    violations.push({ rule: 5, at: 'tools/strangler-facades.json', why: `server/public is gone, so the facade list must be [] (it lists ${facades.length})` });
  }

  const appsDir = join(web, 'apps'), pkgDir = join(web, 'packages');
  const ownerOf = (p) => {
    for (const [kind, dir] of [['app', appsDir], ['package', pkgDir]]) {
      const rel = relative(dir, p);
      if (rel && !rel.startsWith('..') && !rel.startsWith(sep) && rel.split(sep).length >= 1) {
        const name = rel.split(sep)[0];
        return { kind, name, root: join(dir, name) };
      }
    }
    return null;
  };
  const inside = (p, root) => p === root || p.startsWith(root + sep);

  const publicExists = existsSync(join(repo, 'server', 'public'));
  const scanned = files(web);
  for (const file of scanned) {
    const rel = relative(web, file).split(sep).join('/');
    const isFacade = facadeSet.has(file);
    const text = readFileSync(file, 'utf8');
    const owner = ownerOf(file);
    const add = (rule, line, spec, why) => violations.push({ rule, at: `${rel}:${line}`, spec, why });

    // rule 5: the string anywhere in shipping code
    if (!isFacade && text.includes('server/public') && !legacyTreeEntry(rel, { publicExists })) {
      const line = text.slice(0, text.indexOf('server/public')).split('\n').length;
      add(5, line, 'server/public', publicExists
        ? 'names the legacy tree; only tools/strangler-facades.json files and check-boundaries LEGACY_TREE_FILES may (until Phase 0 S8)'
        : 'names the legacy tree, which is gone; only the legacy-release tools in check-boundaries LEGACY_TREE_FILES may');
    }
    if (!owner || !(CODE.has(extname(file)) || extname(file) === '.html')) continue;

    for (const { spec, line } of specifiers(text)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) continue; // node:, http:, data:
      const isRel = spec.startsWith('./') || spec.startsWith('../');
      if (spec.startsWith('/')) {
        if (CODE.has(extname(file)) && /^\/(js|calc)\//.test(spec)) add(2, line, spec, 'absolute /js/ or /calc/ module URL: import a @w40k/* package (or a relative path inside the app)');
        continue;
      }
      const bare = spec.match(/^@w40k\/app-([\w-]+)/);
      if (bare) {
        if (owner.kind === 'package') add(3, line, spec, 'a package must not import an app');
        else if (bare[1] !== owner.name) add(4, line, spec, `app ${owner.name} must not import app ${bare[1]}`);
        continue;
      }
      if (!isRel) continue;
      const target = resolve(dirname(file), spec);
      const ships = shipsFrom(file, owner);
      const allowedOutside = target === join(repo, '40k', 'data', 'version_history.json') || (!ships && inside(target, join(web, 'tools')));
      if (!isFacade && !allowedOutside && !inside(target, owner.root)) {
        add(1, line, spec, `leaves ${owner.kind} ${owner.name} (resolves to ${relative(repo, target)}); use a @w40k/* package`);
      }
      if (owner.kind === 'package' && inside(target, appsDir)) add(3, line, spec, 'a package must not import an app');
      if (owner.kind === 'app' && inside(target, appsDir) && !inside(target, owner.root)) add(4, line, spec, `app ${owner.name} must not import another app`);
      const intoCore = inside(target, join(pkgDir, 'builder-core')) || BUILDER_CORE_LEGACY.test(target);
      if (!isFacade && intoCore && !(owner.kind === 'package' && owner.name === 'builder-core')) {
        add(6, line, spec, 'relative import of a builder-core module: use @w40k/builder-core/<name> (one store.js instance per page)');
      }
    }
  }
  return { violations, scanned: scanned.length, facades };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--root');
  const web = i > 0 ? resolve(process.argv[i + 1]) : undefined;
  const { violations, scanned, facades } = checkBoundaries(web ? { web } : {});
  for (const v of violations) console.log(`BOUNDARY rule ${v.rule} ${v.at}${v.spec ? ` '${v.spec}'` : ''}: ${v.why}`);
  console.log(violations.length
    ? `check-boundaries: ${violations.length} violation(s) in ${scanned} files`
    : `check-boundaries: ok (${scanned} files under web/; ${facades.length} strangler facade(s))`);
  process.exitCode = violations.length ? 1 : 0;
}
