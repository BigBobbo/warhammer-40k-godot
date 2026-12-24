#!/usr/bin/env node
// check-godot-data-sync (Phase 8 prep, .llm/phase8-godot-data-inventory.md §4): the Godot data files that web/ and
// server/ read at run time or build time, listed in web/tools/godot-data-sync.json, checked in `npm run lint`.
//
// Manifest-only mode (today: no mirror is committed, readers still read 40k/):
//   - every entry's `from` exists in 40k/ (a file, or a directory with at least one file: `glob` "*.ext" takes the
//     directory's top-level files of that extension, no glob takes every file under it, recursively; dotfiles are
//     skipped);
//   - every reader exists and names the data (the basename of `from`, or GODOT_DATA_ROOT), unless it is marked
//     `pending` (a reader that lives on another branch until it merges: reported, not failed).
// Mirror mode, per entry, once its `to` exists under web/: the file lists and every file's bytes (sha256) must be
// identical (missing / extra / differing are errors; no JSON or line-ending normalisation).
//
//   node tools/check-godot-data-sync.mjs                 check (exit 1 on any problem)
//   node tools/check-godot-data-sync.mjs --require-mirror  also fail on an entry whose `to` does not exist (after the move)
//   node tools/check-godot-data-sync.mjs --write [--prune] [--only 40k/<rel>]
//                                                        copy 40k/ -> web/ (one way while 40k/ is the source of truth);
//                                                        --prune deletes mirror files 40k/ no longer has
//   node tools/check-godot-data-sync.mjs --reverse       the decommission gate: the mirror is the source; report what
//                                                        40k/ lacks or holds differently (every `to` must exist)
//   --root DIR (the repo root; default web/..)  --manifest FILE (default web/tools/godot-data-sync.json)
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const toPosix = (p) => p.split(sep).join('/');
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** The entry's files, relative to `dir` (posix): a file entry is [''], a glob takes top-level matches only. */
export function entryFiles(dir, glob = null) {
  if (!existsSync(dir)) return null;
  if (statSync(dir).isFile()) return [''];
  const ext = glob === null ? null : (/^\*(\.[^*/]+)$/.exec(glob) ?? [])[1];
  if (glob !== null && ext === undefined) throw new Error(`glob "${glob}": only "*.ext" is supported`);
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) { if (glob === null) walk(p); continue; }
      if (ext === null || e.name.endsWith(ext)) out.push(toPosix(relative(dir, p)));
    }
  };
  walk(dir);
  return out;
}

const fileAt = (base, rel) => (rel === '' ? base : join(base, rel));

/** Compare `src` against `dst` (each an entry root): problems as strings, labelled with the two root names. */
export function compareTrees(src, dst, glob, srcLabel, dstLabel) {
  const a = entryFiles(src, glob) ?? [];
  const b = entryFiles(dst, glob) ?? [];
  const sb = new Set(b);
  const sa = new Set(a);
  const problems = [];
  for (const f of a) {
    if (!sb.has(f)) { problems.push(`missing in ${dstLabel}: ${f || '(the file)'}`); continue; }
    const ha = sha(fileAt(src, f));
    const hb = sha(fileAt(dst, f));
    if (ha !== hb) problems.push(`differs: ${f || '(the file)'} (${srcLabel} ${ha.slice(0, 12)} ${statSync(fileAt(src, f)).size} B, ${dstLabel} ${hb.slice(0, 12)} ${statSync(fileAt(dst, f)).size} B)`);
  }
  for (const f of b) if (!sa.has(f)) problems.push(`extra in ${dstLabel}: ${f || '(the file)'}`);
  return problems;
}

/** Run the check (and --write / --reverse). Returns { problems, notes, stats }. */
export function checkGodotDataSync({ root, manifest, write = false, prune = false, reverse = false, requireMirror = false, only = null }) {
  const m = JSON.parse(readFileSync(manifest, 'utf8'));
  const problems = [];
  const notes = [];
  const stats = { entries: 0, files: 0, mirrored: 0, readers: 0, pending: 0 };
  const seen = new Set();
  for (const e of m.entries ?? []) {
    if (only !== null && e.from !== only) continue;
    const where = `${e.from}`;
    for (const k of ['from', 'to', 'kind', 'readers']) if (e[k] === undefined) problems.push(`${where}: manifest entry has no "${k}"`);
    if (!/^40k\//.test(String(e.from)) || !/^web\//.test(String(e.to))) problems.push(`${where}: "from" must be under 40k/ and "to" under web/ (got ${e.from} -> ${e.to})`);
    if (seen.has(e.from)) problems.push(`${where}: listed twice`);
    seen.add(e.from);
    stats.entries++;
    const from = join(root, e.from);
    const to = join(root, e.to);
    const glob = e.glob ?? null;
    const files = entryFiles(from, glob);
    if (files === null) problems.push(`${where}: does not exist`);
    else if (files.length === 0) problems.push(`${where}: no files${glob ? ` matching ${glob}` : ''}`);
    else stats.files += files.length;
    // readers: exist and name the data
    const token = String(e.from).split('/').pop();
    for (const r of e.readers ?? []) {
      const path = typeof r === 'string' ? r : r.path;
      const pending = typeof r === 'string' ? null : r.pending ?? null;
      const file = join(root, path);
      if (!existsSync(file)) {
        if (pending !== null) { stats.pending++; notes.push(`${where}: reader ${path} pending (${pending})`); }
        else problems.push(`${where}: reader ${path} does not exist`);
        continue;
      }
      stats.readers++;
      const text = readFileSync(file, 'utf8');
      if (!text.includes(token) && !text.includes('GODOT_DATA_ROOT') && !text.includes('godotDataPath')) problems.push(`${where}: reader ${path} does not name "${token}" (nor GODOT_DATA_ROOT)`);
    }
    if (files === null) continue;
    // mirror
    if (write) {
      for (const f of files) {
        const dst = fileAt(to, f);
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(fileAt(from, f), dst);
      }
      if (prune && existsSync(to) && statSync(to).isDirectory()) {
        const keep = new Set(files);
        for (const f of entryFiles(to, glob) ?? []) if (!keep.has(f)) rmSync(join(to, f));
      }
      notes.push(`${where}: wrote ${files.length} file(s) to ${e.to}`);
    }
    if (!existsSync(to)) {
      if (requireMirror || reverse) problems.push(`${where}: mirror ${e.to} does not exist`);
      continue;
    }
    stats.mirrored++;
    const p = reverse ? compareTrees(to, from, glob, 'web', '40k') : compareTrees(from, to, glob, '40k', 'web');
    for (const x of p) problems.push(`${where} -> ${e.to}: ${x}`);
  }
  return { problems, notes, stats };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const val = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const root = val('--root', join(here, '..', '..'));
  const manifest = val('--manifest', join(here, 'godot-data-sync.json'));
  const r = checkGodotDataSync({ root, manifest, write: args.includes('--write'), prune: args.includes('--prune'), reverse: args.includes('--reverse'), requireMirror: args.includes('--require-mirror'), only: val('--only', null) });
  for (const n of r.notes) console.log(`check-godot-data-sync: ${n}`);
  for (const p of r.problems) console.error(`GODOT-DATA ${p}`);
  const s = r.stats;
  const mode = s.mirrored === 0 ? 'manifest-only' : `${s.mirrored} mirrored`;
  if (r.problems.length > 0) {
    console.error(`check-godot-data-sync: ${r.problems.length} problem(s) (${s.entries} entries, ${s.files} files, ${mode})`);
    process.exit(1);
  }
  console.log(`check-godot-data-sync: ok (${s.entries} entries, ${s.files} files in 40k/, ${s.readers} readers${s.pending ? ` + ${s.pending} pending` : ''}, ${mode})`);
}
