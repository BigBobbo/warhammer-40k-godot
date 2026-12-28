#!/usr/bin/env node
// How much of the Combat Calc's test suite a pull request needs (job "changes" of .github/workflows/web-ci.yml).
//
//   none    nothing the calc is built from or tested with changed: a change to the game app alone (/game/).
//   shared  only the packages the game and the calc share changed (the calc's Board, Simulate and live game run the
//           game's engine, AI and board): the calc's unit tests and the e2e scripts of its own (e2e-calc-*.mjs),
//           without the ones in SHARED_SKIPS, which take most of the time and hardly touch the shared code.
//   full    anything else: every calc test.
//
// A path not listed here means full, so a new folder is tested until someone decides otherwise. Only pull requests
// are narrowed: a push to main, and the run deploy-server.yml makes before a deploy, are always full.
// web/tools/test/calc-scope.test.mjs checks the lists against the packages the calc depends on.
//
//   node web/tools/calc-scope.mjs <base-ref>   scope of the changes from <base-ref> to HEAD (no ref: full)
//
// Prints the scope and the e2e matrix entries, and writes them to $GITHUB_OUTPUT (scope, entries).
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Paths that cannot change what the calc does or how it is tested (a trailing / = the whole folder). */
export const NOT_CALC = [
  'web/apps/game/',
  'web/packages/net/',
  'web/packages/tutorial/',
  'web/packages/game-test/',
  'server/tests/', // the relay's own tests: the unit job always runs them
  '.llm/',
  'docs/',
  // Bumped by every release. The calc only shows the version; check-dist (build job) checks that on every run.
  '40k/data/version_history.json',
];
/** The game's packages that the calc bundles too. */
export const SHARED = ['engine', 'ai', 'board', 'sim', 'whatif', 'ui-kit'].map(p => `web/packages/${p}/`);
/** The calc e2e scripts a shared-only change skips: the main suite (6 runners) and the 3D view (three-calc). */
export const SHARED_SKIPS = ['e2e-calc.mjs', 'e2e-calc-3d.mjs'];

const ENTRIES = {
  none: ['builder', 'terrain'],
  shared: ['builder', 'terrain', 'calc-shared'],
  full: ['builder', 'terrain', 'calc-1', 'calc-2', 'calc-3', 'calc-4', 'calc-5', 'calc-6', 'calc-extras'],
};

const under = (file, list) => list.some(p => (p.endsWith('/') ? file.startsWith(p) : file === p));

/** The scope of a list of changed files (repo-relative). No files at all = full: the diff told us nothing. */
export function calcScope(files) {
  if (!files.length) return 'full';
  const rest = files.filter(f => !under(f, NOT_CALC));
  if (!rest.length) return 'none';
  return rest.every(f => under(f, SHARED)) ? 'shared' : 'full';
}

/** The e2e matrix entries of a scope. */
export const e2eEntries = (scope) => ENTRIES[scope];

/** Whether a scope runs a calc test: 'unit' or an e2e script name ("e2e-calc-3d.mjs"). */
export const runsCalc = (scope, what) => scope === 'full' || (scope === 'shared' && !SHARED_SKIPS.includes(what));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  let files = [];
  if (base) {
    // --no-renames: a file moved out of the calc still counts as a change to the calc
    try { files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean); }
    catch (e) { console.log(`::warning::calc-scope: git diff ${base} failed (${e.message}); running every calc test`); }
  }
  // the diff is relative to the repo root whatever the working directory
  const scope = calcScope(files);
  const why = files.filter(f => !under(f, NOT_CALC) && (scope === 'shared' || !under(f, SHARED)));
  console.log(`calc scope: ${scope} (${base ? `${files.length} changed files` : 'not a pull request'})`);
  for (const f of why.slice(0, 20)) console.log(`  because of ${f}`);
  if (why.length > 20) console.log(`  ... and ${why.length - 20} more`);
  const out = `scope=${scope}\nentries=${JSON.stringify(e2eEntries(scope))}\n`;
  console.log(out);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Combat Calc tests: **${scope}** (web/tools/calc-scope.mjs)\n`);
}
