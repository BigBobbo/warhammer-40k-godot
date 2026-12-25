// tools/check-godot-data-sync.mjs (Phase 8 prep, .llm/phase8-godot-data-inventory.md §4) on a temp tree: the
// manifest-only checks (from exists, readers exist and name it, pending readers), the mirror compare (same / differs /
// missing / extra), --write (+ --prune), --require-mirror and --reverse; and the real manifest passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkGodotDataSync, entryFiles } from '../check-godot-data-sync.mjs';

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'w40k-godot-data-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

const MANIFEST = {
  entries: [
    { from: '40k/armies', glob: '*.json', to: 'web/packages/data/godot/armies', kind: 'runtime', readers: ['web/apps/game/src/data.ts'] },
    { from: '40k/data/version_history.json', to: 'web/packages/version/version_history.json', kind: 'build', readers: ['web/packages/version/index.mjs'] },
    { from: '40k/data/tutorials', to: 'web/packages/data/godot/data/tutorials', kind: 'runtime', readers: [{ path: 'web/apps/game/src/tutorial.ts', pending: 'another branch' }] },
  ],
};

const BASE = {
  '40k/armies/orks.json': '{"a":1}\n',
  '40k/armies/custodes.json': '{"b":2}\n',
  '40k/armies/notes.txt': 'not data\n',
  '40k/armies/sub/x.json': '{"nested":true}\n',
  '40k/data/version_history.json': '{"releases":[]}\n',
  '40k/data/tutorials/lessons/t1.json': '{"id":"t1"}\n',
  '40k/data/tutorials/fixtures/t1.w40ksave': 'H4sI',
  'web/apps/game/src/data.ts': "const A = import.meta.glob('../../../../40k/armies/*.json');\n",
  'web/packages/version/index.mjs': "import h from '../../../40k/data/version_history.json' with { type: 'json' };\n",
};

const run = (root, files = {}, opts = {}) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  const { manifest: m, ...rest } = opts;
  const manifest = join(root, 'manifest.json');
  if (!existsSync(manifest)) writeFileSync(manifest, JSON.stringify(m ?? MANIFEST));
  return checkGodotDataSync({ root, manifest, ...rest });
};

test('entryFiles: a glob takes top-level matches only; no glob recurses; dotfiles skipped; a file entry is [""]', () => {
  const root = tree({ ...BASE, '40k/data/tutorials/.hidden': 'x' });
  assert.deepEqual(entryFiles(join(root, '40k/armies'), '*.json'), ['custodes.json', 'orks.json']);
  assert.deepEqual(entryFiles(join(root, '40k/data/tutorials')), ['fixtures/t1.w40ksave', 'lessons/t1.json']);
  assert.deepEqual(entryFiles(join(root, '40k/data/version_history.json')), ['']);
  assert.equal(entryFiles(join(root, '40k/nope')), null);
});

test('manifest-only: clean tree passes; the pending reader is a note, not a problem; nothing is mirrored', () => {
  const r = run(tree(BASE));
  assert.deepEqual(r.problems, []);
  assert.equal(r.stats.mirrored, 0);
  assert.equal(r.stats.pending, 1);
  assert.equal(r.stats.files, 5);
  assert.ok(r.notes.some((n) => /pending \(another branch\)/.test(n)));
});

test('manifest-only: a missing source, a missing reader and a reader that does not name the data fail', () => {
  const root = tree({ ...BASE, 'web/packages/version/index.mjs': 'export const V = "1.0.0";\n' });
  const manifest = { entries: [...MANIFEST.entries, { from: '40k/terrain_layouts', glob: '*.json', to: 'web/x', kind: 'build', readers: ['web/gone.ts'] }] };
  const r = run(root, {}, { manifest });
  assert.ok(r.problems.some((p) => /40k\/terrain_layouts: does not exist/.test(p)), r.problems.join('\n'));
  assert.ok(r.problems.some((p) => /reader web\/gone\.ts does not exist/.test(p)));
  assert.ok(r.problems.some((p) => /reader web\/packages\/version\/index\.mjs does not name "version_history\.json"/.test(p)));
  // GODOT_DATA_ROOT counts as naming it
  const ok = run(tree({ ...BASE, 'web/packages/version/index.mjs': "import { godotDataPath } from '@w40k/data/godot-root';\n" }));
  assert.deepEqual(ok.problems, []);
});

test('manifest-only: entries must map 40k/ -> web/ and be listed once', () => {
  const manifest = { entries: [MANIFEST.entries[0], MANIFEST.entries[0], { ...MANIFEST.entries[1], to: 'server/x.json' }] };
  const r = run(tree(BASE), {}, { manifest });
  assert.ok(r.problems.some((p) => /listed twice/.test(p)));
  assert.ok(r.problems.some((p) => /must be under 40k\/ and "to" under web\//.test(p)));
});

test('mirror: identical passes; a differing byte, a missing file and an extra file fail', () => {
  const mirror = {
    'web/packages/data/godot/armies/orks.json': '{"a":1}\n',
    'web/packages/data/godot/armies/custodes.json': '{"b":2}\n',
    'web/packages/version/version_history.json': '{"releases":[]}\n',
  };
  const same = run(tree({ ...BASE, ...mirror }));
  assert.deepEqual(same.problems, []);
  assert.equal(same.stats.mirrored, 2);
  const bad = run(tree({ ...BASE, ...mirror,
    'web/packages/data/godot/armies/orks.json': '{"a":1}\r\n',
    'web/packages/data/godot/armies/stray.json': '{}\n',
  }));
  assert.ok(bad.problems.some((p) => /differs: orks\.json/.test(p)), bad.problems.join('\n'));
  assert.ok(bad.problems.some((p) => /extra in web: stray\.json/.test(p)));
  const missing = run(tree({ ...BASE, 'web/packages/data/godot/armies/orks.json': '{"a":1}\n' }));
  assert.ok(missing.problems.some((p) => /missing in web: custodes\.json/.test(p)));
});

test('--require-mirror fails on entries without a mirror; --write copies 40k/ -> web/ and then passes; --prune drops extras', () => {
  const root = tree({ ...BASE, 'web/packages/data/godot/armies/stray.json': '{}\n' });
  const req = run(root, {}, { requireMirror: true });
  assert.ok(req.problems.some((p) => /mirror web\/packages\/version\/version_history\.json does not exist/.test(p)));
  const w = run(root, {}, { write: true });
  assert.ok(w.problems.some((p) => /extra in web: stray\.json/.test(p)), 'write without --prune keeps and reports extras');
  assert.equal(readFileSync(join(root, 'web/packages/data/godot/data/tutorials/lessons/t1.json'), 'utf8'), '{"id":"t1"}\n');
  assert.ok(!existsSync(join(root, 'web/packages/data/godot/armies/notes.txt')), 'the glob decides what is copied');
  const wp = run(root, {}, { write: true, prune: true });
  assert.deepEqual(wp.problems, []);
  assert.ok(!existsSync(join(root, 'web/packages/data/godot/armies/stray.json')));
  assert.deepEqual(run(root, {}, { requireMirror: true }).problems, []);
});

test('--reverse: the mirror is the source; what 40k/ lacks or holds differently is reported', () => {
  const root = tree(BASE);
  run(root, {}, { write: true });
  writeFileSync(join(root, 'web/packages/data/godot/armies/new.json'), '{"n":1}\n');
  writeFileSync(join(root, '40k/data/version_history.json'), '{"releases":[1]}\n');
  const r = run(root, {}, { reverse: true });
  assert.ok(r.problems.some((p) => /missing in 40k: new\.json/.test(p)), r.problems.join('\n'));
  assert.ok(r.problems.some((p) => /version_history\.json.*differs/.test(p)));
});

test('the real manifest (web/tools/godot-data-sync.json) passes on this checkout', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const r = checkGodotDataSync({ root: join(here, '..', '..', '..'), manifest: join(here, '..', 'godot-data-sync.json') });
  assert.deepEqual(r.problems, []);
  assert.ok(r.stats.entries >= 14 && r.stats.files > 100, JSON.stringify(r.stats));
});
