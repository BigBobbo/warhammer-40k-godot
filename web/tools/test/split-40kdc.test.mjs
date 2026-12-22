// Phase 0 S10: the 40kdc RAW_DATA split into JSON chunks (web/tools/data/split-40kdc.mjs, design §6 item 2).
// The parity gate CI runs: the committed bundle is split, its chunks reassemble to the RAW_DATA hashes the splitter
// recorded from the embedded string, both loaders give that RAW_DATA, and a re-split is byte-identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  split, check, rawHashes, canonicalJSON, findEmbeddedRaw, isSplit, DEFAULT_BUNDLE, IMPORT_SPECIFIER,
} from '../data/split-40kdc.mjs';

const DIR = join(DEFAULT_BUNDLE, '..');
const META = JSON.parse(readFileSync(join(DIR, 'chunks', '_meta.json'), 'utf8'));
const quiet = () => {};

/** An esbuild-shaped bundle embedding `raw` the way esbuild prints it (template literal, minified names). */
function unsplitBundle(raw, { banner = '/*! fixture banner */\n', str = 'wl', loc = 'Ki', extra = '' } = {}) {
  const lit = JSON.stringify(raw).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return `${banner}var a=1;var ${str}=\`${lit}\`,${loc}=JSON.parse(${str});var V="9.8.7";${extra}` +
    `function emb(){return ${loc}}export{emb as embedded,${loc} as RAW_DATA,V as DATASET_VERSION};\n`;
}

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'split-40kdc-'));
}

test('the committed 40kdc bundle is split and passes the --check gate', () => {
  const src = readFileSync(DEFAULT_BUNDLE, 'utf8');
  assert.ok(isSplit(src), 'imports loadRaw from ' + IMPORT_SPECIFIER);
  assert.ok(src.startsWith('/*!'), 'the 40kdc licence banner is still the first thing in the bundle');
  assert.ok(src.length < 4 * 1024 * 1024, `bundle is ${src.length} bytes: RAW_DATA is not embedded any more`);
  assert.deepEqual(check(), []);
});

test('RAW_DATA through @w40k/data/40kdc (Node: fs loader) hashes equal to the embedded RAW_DATA', async () => {
  const dc = await import('@w40k/data/40kdc');
  assert.equal(dc.DATASET_VERSION, META.dataset_version);
  assert.deepEqual(Object.keys(dc.RAW_DATA), META.key_order, 'original key order');
  const h = rawHashes(dc.RAW_DATA);
  assert.equal(h.canonical_sha256, META.raw_canonical_sha256);
  assert.equal(h.json_sha256, META.raw_json_sha256);
  // the package API built on RAW_DATA still works (Dataset.embedded() reads it)
  assert.ok(dc.Dataset.embedded().units.items.length > 1000);
});

test('the browser loader (fetch + new URL(…, import.meta.url)) gives the same RAW_DATA; a failed chunk rejects', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    const text = readFileSync(fileURLToPath(url), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  try {
    const { loadRaw } = await import(pathToFileURL(join(DIR, 'load-raw.browser.mjs')).href + '?ok');
    const raw = await loadRaw();
    assert.equal(seen.length, META.chunks.length);
    assert.ok(seen.every(u => /\/40kdc\/chunks\/[\w]+\.json$/.test(u)), seen.join(' '));
    assert.deepEqual(Object.keys(raw), META.key_order);
    assert.equal(rawHashes(raw).json_sha256, META.raw_json_sha256);

    globalThis.fetch = async (url) => ({ ok: !String(url).endsWith('/weapons.json'), status: 404, json: async () => ({}) });
    const again = await import(pathToFileURL(join(DIR, 'load-raw.browser.mjs')).href + '?fail');
    await assert.rejects(again.loadRaw(), /dataset chunk weapons failed to load: HTTP 404/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('re-splitting the committed data is byte-identical (bundle-browser.mjs regeneration is deterministic)', () => {
  // rebuild the unsplit esbuild output from the split bundle + chunks, split it again in a temp dir, compare
  const src = readFileSync(DEFAULT_BUNDLE, 'utf8');
  const raw = Object.assign({}, ...META.chunks.map(c => JSON.parse(readFileSync(join(DIR, 'chunks', c.file), 'utf8'))));
  const ordered = Object.fromEntries(META.key_order.map(k => [k, raw[k]]));
  const local = /(?<![\w$])([\w$]+) as RAW_DATA(?![\w$])/.exec(src)[1];
  const lit = JSON.stringify(ordered).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  const lines = src.split('\n');
  const importAt = lines.indexOf(`import{loadRaw}from"${IMPORT_SPECIFIER}";`);
  assert.ok(importAt > 0);
  lines.splice(importAt - 1, 2); // the note line and the import line split() adds after the banner
  const unsplit = lines.join('\n').replace(`var ${local}=await loadRaw();`, `var zz9=\`${lit}\`,${local}=JSON.parse(zz9);`);
  const t = tmpDir();
  try {
    const b = join(t, '40kdc-data.mjs');
    writeFileSync(b, unsplit);
    split({ bundle: b, log: quiet });
    assert.equal(readFileSync(b, 'utf8'), src, 'bundle');
    for (const f of ['load-raw.browser.mjs', 'load-raw.node.mjs']) assert.equal(readFileSync(join(t, f), 'utf8'), readFileSync(join(DIR, f), 'utf8'), f);
    const files = readdirSync(join(DIR, 'chunks')).sort();
    assert.deepEqual(readdirSync(join(t, 'chunks')).sort(), files);
    for (const f of files) assert.ok(readFileSync(join(t, 'chunks', f)).equals(readFileSync(join(DIR, 'chunks', f))), f);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('split(): a small bundle with awkward strings reassembles exactly, in the original key order', async () => {
  const raw = {
    zeta: [{ s: 'back`tick ${not a sub} \\ backslash \n newline \u2014 dash' }],
    units: [{ id: 'u1', pts: 1.5 }],
    terrainLayouts: [{ id: 't' }],
    misc1: { nested: { b: 2, a: 1 } },
    weapons: [],
    hullShapes: [1, 2, 3],
  };
  const t = tmpDir();
  try {
    const b = join(t, 'x.mjs');
    writeFileSync(b, unsplitBundle(raw));
    const r = split({ bundle: b, log: quiet });
    assert.deepEqual(r.order, Object.keys(raw));
    assert.deepEqual(r.chunks.map(c => c.name), ['units', 'weapons', 'terrain', 'misc']);
    assert.deepEqual(r.chunks.find(c => c.name === 'terrain').keys, ['terrainLayouts', 'hullShapes']);
    assert.deepEqual(r.chunks.find(c => c.name === 'misc').keys, ['zeta', 'misc1']);
    const out = readFileSync(b, 'utf8');
    assert.ok(out.startsWith('/*! fixture banner */\n// RAW_DATA is loaded'), out.slice(0, 80));
    assert.ok(out.includes('var Ki=await loadRaw();var V="9.8.7"'));
    assert.ok(!out.includes('JSON.parse(wl)'));
    assert.deepEqual(check({ bundle: b }), []);
    const { loadRaw } = await import(pathToFileURL(join(t, 'load-raw.node.mjs')).href);
    const back = await loadRaw();
    assert.deepEqual(back, raw);
    assert.deepEqual(Object.keys(back), Object.keys(raw));
    assert.equal(canonicalJSON(back), canonicalJSON(raw));
    assert.throws(() => split({ bundle: b, log: quiet }), /already split/);
    // --check catches a hand-edited chunk
    writeFileSync(join(t, 'chunks', 'units.json'), JSON.stringify({ units: [{ id: 'u1', pts: 2 }] }) + '\n');
    assert.ok(check({ bundle: b }).some(p => /canonical sha256/.test(p)));
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('split() refuses what it cannot rewrite safely, and leaves the bundle untouched', () => {
  const t = tmpDir();
  try {
    const cases = [
      [unsplitBundle({ units: [] }, { extra: 'console.log(wl);' }), /wl is used outside/],
      [unsplitBundle({ units: [] }).replace('Ki as RAW_DATA,', ''), /as RAW_DATA/],
      ['var wl=`{"units":${1}}`,Ki=JSON.parse(wl);var V="1";export{Ki as RAW_DATA,V as DATASET_VERSION};\n', /substitution/],
    ];
    for (const [src, re] of cases) {
      const b = join(t, 'x.mjs');
      writeFileSync(b, src);
      assert.throws(() => split({ bundle: b, log: quiet }), re);
      assert.equal(readFileSync(b, 'utf8'), src);
    }
    // a stray file in chunks/ is refused rather than shipped or silently kept
    mkdirSync(join(t, 'chunks'), { recursive: true });
    writeFileSync(join(t, 'chunks', 'old.json'), '{}');
    const b = join(t, 'x.mjs');
    writeFileSync(b, unsplitBundle({ units: [] }));
    assert.throws(() => split({ bundle: b, log: quiet }), /old\.json/);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('findEmbeddedRaw decodes esbuild template escapes exactly', () => {
  const raw = { units: [{ s: 'a`b\\c${d}' }] };
  const { json, rawLocal } = findEmbeddedRaw(unsplitBundle(raw, { str: 'S$', loc: '$R' }));
  assert.equal(rawLocal, '$R');
  assert.deepEqual(JSON.parse(json), raw);
});
