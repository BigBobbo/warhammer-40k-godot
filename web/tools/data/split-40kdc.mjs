#!/usr/bin/env node
// Split the 40kdc dataset bundle's RAW_DATA into per-collection JSON chunks (Phase 0 S10,
// .llm/phase0-workspace-design.md §6 item 2).
//
// The bundle web/packages/data/src/40kdc/40kdc-data.mjs (@w40k/data/40kdc, written by
// scripts/40kdc/bundle-browser.mjs with esbuild) embeds the package's raw collections as one ~10.7 MB JSON string:
//
//     var wl=`{"units":[…],…}`,Ki=JSON.parse(wl);          (minified names: they change between esbuild runs)
//
// This tool rewrites that statement into
//
//     var Ki=await loadRaw();                              (top-level await: the exported names stay synchronous)
//
// imports loadRaw from '#40kdc-raw' (web/packages/data/package.json "imports": the `browser` condition fetches the
// chunks with fetch(new URL('./chunks/<name>.json', import.meta.url)), which Vite emits as hashed assets; the
// `default` condition reads them with node:fs), and writes next to the bundle:
//
//     chunks/{units,weapons,abilities,stratagems,enhancements,phaseMappings,unitCompositions,terrain,
//             wargearOptions,detachments,misc}.json      each an object of the collections it holds
//     chunks/_meta.json                                   dataset version, key order, per-chunk sha256, the RAW_DATA
//                                                         hashes, and the 40kdc attribution
//     chunks/LICENSE-40kdc.txt                            the 40kdc licence and attribution notice
//     load-raw.browser.mjs, load-raw.node.mjs             the two loaders; both reassemble RAW_DATA in the ORIGINAL
//                                                         key order
//
// Offline and deterministic: the same bundle gives byte-identical output, and bundle-browser.mjs calls split() right
// after esbuild, so a regeneration of the committed data is identical.
//
// Gate (split() throws, and writes no bundle, when it fails): RAW_DATA reassembled from the chunks just written has
// the same sha256(canonicalJSON) — keys sorted at every level — and the same sha256(JSON.stringify) — key order kept
// — as the RAW_DATA parsed from the embedded string. DATASET_VERSION is not touched (it stays a literal in the bundle).
//
//   node tools/data/split-40kdc.mjs [--bundle FILE]          split an esbuild bundle (refuses an already split one)
//   node tools/data/split-40kdc.mjs --check [--bundle FILE]  verify a split bundle: chunks reassemble to the hashes in
//                                                            _meta.json, and the loaders, _meta.json and the licence
//                                                            are exactly what split() writes (CI runs this)
// FILE defaults to web/packages/data/src/40kdc/40kdc-data.mjs. Node builtins only (scripts/40kdc imports this file
// and has no web/ dependencies).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const DEFAULT_BUNDLE = join(REPO, 'web', 'packages', 'data', 'src', '40kdc', '40kdc-data.mjs');

/** Chunk name -> the RAW_DATA collections it holds. Every collection not named here goes to `misc`. */
export const CHUNKS = [
  ['units', ['units']],
  ['weapons', ['weapons']],
  ['abilities', ['abilities']],
  ['stratagems', ['stratagems']],
  ['enhancements', ['enhancements']],
  ['phaseMappings', ['phaseMappings']],
  ['unitCompositions', ['unitCompositions']],
  ['terrain', ['terrainTemplates', 'terrainLayouts', 'hullShapes']],
  ['wargearOptions', ['wargearOptions']],
  ['detachments', ['detachments']],
  ['misc', null],
];

export const IMPORT_SPECIFIER = '#40kdc-raw';
const IMPORT_LINE = `import{loadRaw}from"${IMPORT_SPECIFIER}";`;
const SPLIT_NOTE = '// RAW_DATA is loaded from ./chunks/*.json through #40kdc-raw (web/tools/data/split-40kdc.mjs, Phase 0 S10).';
const ATTRIBUTION = 'Powered by 40kdc-data (https://40kdc.alpacasoft.dev)';

// ---- hashing --------------------------------------------------------------------------------------------------
/** JSON with object keys sorted at every level (arrays keep their order). */
export function canonicalJSON(v) {
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const rawHashes = (raw) => ({ canonical_sha256: sha256(canonicalJSON(raw)), json_sha256: sha256(JSON.stringify(raw)) });

// ---- reading the esbuild bundle -------------------------------------------------------------------------------
const ID = '[A-Za-z_$][\\w$]*';
const esc = (s) => s.replace(/[$]/g, '\\$');
const countIdent = (src, id) => (src.match(new RegExp(`(?<![\\w$])${esc(id)}(?![\\w$])`, 'g')) || []).length;

/** The alias a name is exported under in the bundle's final `export{…}`: `Ki as RAW_DATA` -> 'Ki'. */
function exportedLocal(src, name) {
  const all = [...src.matchAll(new RegExp(`(?<![\\w$])(${ID}) as ${name}(?![\\w$])`, 'g'))];
  if (all.length !== 1) throw new Error(`split-40kdc: expected one "<local> as ${name}" export, found ${all.length}`);
  return all[0][1];
}

/** Decode a template-literal body (esbuild escapes '\\', '`' and '${'; it holds no substitutions). */
function decodeTemplate(body) {
  if (/(^|[^\\])(\\\\)*\$\{/.test(body)) throw new Error('split-40kdc: the RAW_DATA template literal has a ${…} substitution');
  return vm.runInNewContext('`' + body + '`', Object.create(null), { timeout: 30000 });
}

/**
 * Find `var <S>=`<json>`,<R>=JSON.parse(<S>);` where <R> is exported as RAW_DATA.
 * Returns { start, end, rawLocal, json } (end is just past the ';').
 */
export function findEmbeddedRaw(src) {
  const rawLocal = exportedLocal(src, 'RAW_DATA');
  const tail = new RegExp(`\`,${esc(rawLocal)}=JSON\\.parse\\((${ID})\\);`, 'g');
  const tails = [...src.matchAll(tail)];
  if (tails.length !== 1) throw new Error(`split-40kdc: expected one "\`,${rawLocal}=JSON.parse(<s>);", found ${tails.length}`);
  const strLocal = tails[0][1];
  const head = `var ${strLocal}=\``;
  const start = src.lastIndexOf(head, tails[0].index);
  if (start < 0 || src.indexOf(head) !== start) throw new Error(`split-40kdc: no single "${head}" before the RAW_DATA parse`);
  const end = tails[0].index + tails[0][0].length;
  const body = src.slice(start + head.length, tails[0].index);
  // the string variable must be used only by that JSON.parse (outside its own declaration)
  const rest = src.slice(0, start) + src.slice(end);
  if (countIdent(rest, strLocal) !== 0) throw new Error(`split-40kdc: ${strLocal} is used outside "${rawLocal}=JSON.parse(${strLocal})"; refusing to remove it`);
  return { start, end, rawLocal, json: decodeTemplate(body) };
}

export function datasetVersion(src) {
  const local = exportedLocal(src, 'DATASET_VERSION');
  const m = new RegExp(`(?<![\\w$])${esc(local)}="([^"]+)"`).exec(src);
  if (!m) throw new Error(`split-40kdc: DATASET_VERSION (${local}) is not a string literal`);
  return m[1];
}

// ---- what split() writes ---------------------------------------------------------------------------------------
/** [{ name, keys }] for a RAW_DATA key order (empty chunks dropped; misc keeps the original order). */
export function plan(keyOrder) {
  const named = new Set(CHUNKS.flatMap(([, keys]) => keys || []));
  return CHUNKS.map(([name, keys]) => ({ name, keys: keys ? keys.filter(k => keyOrder.includes(k)) : keyOrder.filter(k => !named.has(k)) }))
    .filter(c => c.keys.length);
}

export const chunkText = (raw, keys) => JSON.stringify(Object.fromEntries(keys.map(k => [k, raw[k]]))) + '\n';

const GENERATED = '// Generated by web/tools/data/split-40kdc.mjs (Phase 0 S10) — do not edit by hand.';

function assembleSrc(order) {
  return `const ORDER = ${JSON.stringify(order)};

// RAW_DATA in the bundle's original key order, from the parsed chunks (each an object of collections).
function assemble(parts) {
  const byKey = Object.assign({}, ...parts);
  const raw = {};
  for (const k of ORDER) {
    if (!(k in byKey)) throw new Error('[40kdc] dataset chunk missing collection ' + k);
    raw[k] = byKey[k];
  }
  return raw;
}`;
}

export function browserLoaderText({ chunks, order }) {
  return `${GENERATED}
// RAW_DATA of the 40kdc dataset (40kdc-data.mjs) in the browser: the "browser" condition of #40kdc-raw.
// Each new URL('./chunks/<name>.json', import.meta.url) is a literal, so Vite emits the chunk as a hashed asset;
// the service worker precaches it like any other built file. A failed chunk rejects the bundle's top-level await,
// so the page's module import fails as it would for a missing JS chunk.
const CHUNKS = [
${chunks.map(c => `  ['${c.name}', new URL('./chunks/${c.name}.json', import.meta.url)],`).join('\n')}
];
${assembleSrc(order)}

export async function loadRaw() {
  const parts = await Promise.all(CHUNKS.map(async ([name, url]) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(\`[40kdc] dataset chunk \${name} failed to load: HTTP \${res.status} \${url}\`);
    return res.json();
  }));
  return assemble(parts);
}
`;
}

export function nodeLoaderText({ chunks, order }) {
  return `${GENERATED}
// RAW_DATA of the 40kdc dataset (40kdc-data.mjs) in Node (tests, generators): the "default" condition of #40kdc-raw.
import { readFile } from 'node:fs/promises';

const CHUNKS = ${JSON.stringify(chunks.map(c => c.name))};
${assembleSrc(order)}

export async function loadRaw() {
  const parts = await Promise.all(CHUNKS.map(async (name) =>
    JSON.parse(await readFile(new URL(\`./chunks/\${name}.json\`, import.meta.url), 'utf8'))));
  return assemble(parts);
}
`;
}

export function licenseText(version) {
  return `40kdc-data ${version} — the RAW_DATA collections in this directory
==================================================================

These JSON files are the raw authored collections of the @alpaca-software/40kdc-data
package (v${version}), split out of its browser bundle (../40kdc-data.mjs) by
web/tools/data/split-40kdc.mjs.

Source: https://github.com/wn-mitch/40kdc-data

Licensing (from the package README, "Licensing & attribution"):
- Code (tools/): MIT + attribution requirement (the package's LICENSE-TOOLS).
- Embedded enrichment data (data/enrichment/): CC BY 4.0 —
  attribution: Alpaca Software and the 40kdc community contributors
  (https://github.com/wn-mitch/40kdc-data).
- JSON Schemas: CC0.

Public deployment requirement: any publicly accessible application or service that
ships this package as part of its end-user product must display a visible credit
containing the text "Powered by 40kdc-data" and a link to https://40kdc.alpacasoft.dev
in a user-accessible location. The army builder and the Combat Calc show that link.
`;
}

export function metaText({ version, order, chunks, texts, hashes }) {
  return JSON.stringify({
    _comment: 'Generated by web/tools/data/split-40kdc.mjs (Phase 0 S10) — do not edit by hand. RAW_DATA of the 40kdc dataset bundle (../40kdc-data.mjs), one JSON file per chunk; the loaders (../load-raw.*.mjs) reassemble it in key_order. raw_* are the hashes of RAW_DATA as embedded in the esbuild bundle before the split.',
    source: '@alpaca-software/40kdc-data',
    dataset_version: version,
    attribution: ATTRIBUTION,
    license: 'LICENSE-40kdc.txt',
    key_order: order,
    chunks: chunks.map(c => ({ name: c.name, file: `${c.name}.json`, keys: c.keys, bytes: Buffer.byteLength(texts[c.name]), sha256: sha256(texts[c.name]) })),
    raw_canonical_sha256: hashes.canonical_sha256,
    raw_json_sha256: hashes.json_sha256,
  }, null, 1) + '\n';
}

const pathsFor = (bundle) => {
  const dir = dirname(bundle);
  return { dir, chunkDir: join(dir, 'chunks'), browser: join(dir, 'load-raw.browser.mjs'), node: join(dir, 'load-raw.node.mjs') };
};

/** RAW_DATA reassembled from the chunk files on disk, in `order` (what both loaders do). */
export function readChunks(chunkDir, chunks, order) {
  const byKey = Object.assign({}, ...chunks.map(c => JSON.parse(readFileSync(join(chunkDir, `${c.name}.json`), 'utf8'))));
  const raw = {};
  for (const k of order) {
    if (!(k in byKey)) throw new Error(`split-40kdc: ${k} is in no chunk`);
    raw[k] = byKey[k];
  }
  return raw;
}

// ---- split / check ----------------------------------------------------------------------------------------------
export function isSplit(src) {
  return src.includes(IMPORT_LINE);
}

/** Split an esbuild bundle in place. Returns a report; throws (bundle untouched) when the hash gate fails. */
export function split({ bundle = DEFAULT_BUNDLE, log = console.log } = {}) {
  const src = readFileSync(bundle, 'utf8');
  if (isSplit(src)) throw new Error(`split-40kdc: ${bundle} is already split (use --check)`);
  const version = datasetVersion(src);
  const { start, end, rawLocal, json } = findEmbeddedRaw(src);
  const raw = JSON.parse(json);
  const order = Object.keys(raw);
  const before = rawHashes(raw);
  const chunks = plan(order);
  const texts = Object.fromEntries(chunks.map(c => [c.name, chunkText(raw, c.keys)]));

  const p = pathsFor(bundle);
  mkdirSync(p.chunkDir, { recursive: true });
  const wanted = new Set([...chunks.map(c => `${c.name}.json`), '_meta.json', 'LICENSE-40kdc.txt']);
  const stale = readdirSync(p.chunkDir).filter(f => !wanted.has(f));
  if (stale.length) throw new Error(`split-40kdc: ${relative(REPO, p.chunkDir)} has files split() does not write: ${stale.join(', ')} (delete them)`);
  for (const c of chunks) writeFileSync(join(p.chunkDir, `${c.name}.json`), texts[c.name]);

  // the gate: what the loaders will reassemble from disk equals the embedded RAW_DATA, values and key order
  const after = rawHashes(readChunks(p.chunkDir, chunks, order));
  if (after.canonical_sha256 !== before.canonical_sha256 || after.json_sha256 !== before.json_sha256) {
    throw new Error(`split-40kdc: GATE FAILED — RAW_DATA from the chunks ${JSON.stringify(after)} != embedded ${JSON.stringify(before)}; the bundle was not rewritten`);
  }

  writeFileSync(join(p.chunkDir, '_meta.json'), metaText({ version, order, chunks, texts, hashes: before }));
  writeFileSync(join(p.chunkDir, 'LICENSE-40kdc.txt'), licenseText(version));
  writeFileSync(p.browser, browserLoaderText({ chunks, order }));
  writeFileSync(p.node, nodeLoaderText({ chunks, order }));

  // the banner comment stays first; the import goes right after it
  const bannerEnd = src.startsWith('/*') ? src.indexOf('*/') + 2 : 0;
  const nl = src[bannerEnd] === '\n' ? 1 : 0;
  const out = src.slice(0, bannerEnd + nl) + SPLIT_NOTE + '\n' + IMPORT_LINE + '\n'
    + src.slice(bannerEnd + nl, start) + `var ${rawLocal}=await loadRaw();` + src.slice(end);
  writeFileSync(bundle, out);
  const total = chunks.reduce((s, c) => s + Buffer.byteLength(texts[c.name]), 0);
  log(`split-40kdc: ${relative(REPO, bundle)} ${(src.length / 1048576).toFixed(2)} -> ${(out.length / 1048576).toFixed(2)} MB; ` +
    `${chunks.length} chunks (${(total / 1048576).toFixed(2)} MB) in ${relative(REPO, p.chunkDir)}; RAW_DATA ${before.canonical_sha256} (v${version}) — gate PASS`);
  return { version, order, chunks, hashes: before };
}

/** Verify a split bundle; returns a list of problems (empty = PASS). */
export function check({ bundle = DEFAULT_BUNDLE } = {}) {
  const problems = [];
  const src = readFileSync(bundle, 'utf8');
  if (!isSplit(src)) return [`${relative(REPO, bundle)} is not split (no ${IMPORT_LINE})`];
  const rawLocal = exportedLocal(src, 'RAW_DATA');
  if (!src.includes(`var ${rawLocal}=await loadRaw();`)) problems.push(`the bundle does not set RAW_DATA (${rawLocal}) from await loadRaw()`);
  if (/JSON\.parse\([\w$]+\);/.test(src) && src.length > 4 * 1048576) problems.push('the bundle still looks like it embeds RAW_DATA (over 4 MB)');
  const p = pathsFor(bundle);
  const metaPath = join(p.chunkDir, '_meta.json');
  if (!existsSync(metaPath)) return [...problems, `${relative(REPO, metaPath)} missing`];
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const version = datasetVersion(src);
  if (meta.dataset_version !== version) problems.push(`_meta.json dataset_version ${meta.dataset_version} != the bundle's DATASET_VERSION ${version}`);
  const chunks = meta.chunks.map(c => ({ name: c.name, keys: c.keys }));
  const expectPlan = JSON.stringify(plan(meta.key_order));
  if (JSON.stringify(chunks) !== expectPlan) problems.push('_meta.json chunks do not follow the CHUNKS plan for its key_order');
  const texts = {};
  for (const c of chunks) {
    const f = join(p.chunkDir, `${c.name}.json`);
    if (!existsSync(f)) { problems.push(`chunk ${c.name}.json missing`); continue; }
    texts[c.name] = readFileSync(f, 'utf8');
  }
  if (problems.length) return problems;
  const raw = readChunks(p.chunkDir, chunks, meta.key_order);
  const h = rawHashes(raw);
  if (h.canonical_sha256 !== meta.raw_canonical_sha256) problems.push(`RAW_DATA canonical sha256 ${h.canonical_sha256} != _meta.json ${meta.raw_canonical_sha256}`);
  if (h.json_sha256 !== meta.raw_json_sha256) problems.push(`RAW_DATA json sha256 ${h.json_sha256} != _meta.json ${meta.raw_json_sha256}`);
  for (const c of chunks) if (texts[c.name] !== chunkText(raw, c.keys)) problems.push(`${c.name}.json is not in split()'s exact form`);
  const expect = [
    [metaPath, metaText({ version, order: meta.key_order, chunks, texts, hashes: { canonical_sha256: meta.raw_canonical_sha256, json_sha256: meta.raw_json_sha256 } })],
    [join(p.chunkDir, 'LICENSE-40kdc.txt'), licenseText(version)],
    [p.browser, browserLoaderText({ chunks, order: meta.key_order })],
    [p.node, nodeLoaderText({ chunks, order: meta.key_order })],
  ];
  for (const [f, text] of expect) {
    if (!existsSync(f)) problems.push(`${relative(REPO, f)} missing`);
    else if (readFileSync(f, 'utf8') !== text) problems.push(`${relative(REPO, f)} differs from what split-40kdc.mjs writes`);
  }
  const wanted = new Set([...chunks.map(c => `${c.name}.json`), '_meta.json', 'LICENSE-40kdc.txt']);
  const extra = readdirSync(p.chunkDir).filter(f => !wanted.has(f));
  if (extra.length) problems.push(`unexpected files in ${relative(REPO, p.chunkDir)}: ${extra.join(', ')}`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--bundle');
  const bundle = i < 0 ? DEFAULT_BUNDLE : resolve(args[i + 1]);
  if (args.includes('--check')) {
    const problems = check({ bundle });
    for (const p of problems) console.error(`SPLIT-40KDC FAIL ${p}`);
    console.log(problems.length ? `split-40kdc --check: ${problems.length} problem(s)` : `split-40kdc --check: PASS (${relative(REPO, bundle)})`);
    process.exitCode = problems.length ? 1 : 0;
  } else {
    split({ bundle });
  }
}
