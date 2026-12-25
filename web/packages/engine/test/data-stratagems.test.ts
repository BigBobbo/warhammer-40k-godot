// Stratagem data layer (src/data/csv.ts, src/data/stratagems/) against Godot's
// real FactionStratagemLoader and StratagemManager tables.
//
// Oracles (40k/tools/parity/export_data_goldens.gd, sections
// 40k/tools/parity/datagoldens/stratagems.gd and stratagems_core.gd):
//   test/fixtures/godot-data-stratagems.json.gz       CSV parse, faction codes, every
//     faction's load_all_faction_stratagems, load_faction_stratagems per detachment
//   test/fixtures/godot-data-stratagems_core.json.gz  core registry, codex registries,
//     implemented marking, unit_matches_target, get_faction_stratagems_for_trigger
// Regenerate: see src/data/README.md (stratagems).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGolden, plain, assertGoldenEqual, compareGolden } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { parseCsvText } from '../src/data/csv.ts';
import { stripEdges } from '../src/data/godot-string.ts';
import { buildGenerated, buildFactionData } from '../src/data/stratagems/build.ts';
import {
  FactionStratagemLoader,
  coreStratagems,
  markCustomImplemented,
  unitMatchesTarget,
  getFactionStratagemsForTrigger,
} from '../src/data/stratagems/index.ts';
import type { CoreStratagemData, FactionStratagemData, Obj } from '../src/data/stratagems/index.ts';
import { REPO_ROOT, GENERATED_DIR, generatedText } from '../src/data/build.ts';

type G = { [k: string]: Golden };
const GOLD = readGolden('godot-data-stratagems.json.gz') as G;
const CORE = readGolden('godot-data-stratagems_core.json.gz') as G;
const csvText = (n: string): string => readFileSync(join(REPO_ROOT, '40k/data', `${n}.csv`), 'utf8');

// Fresh build from the raw CSV (what the committed generated files must equal).
const FRESH = buildGenerated(REPO_ROOT);
const factionData = FRESH['stratagems-faction.json'] as FactionStratagemData;
const coreData = FRESH['stratagems-core.json'] as CoreStratagemData;
const loader = new FactionStratagemLoader(factionData);

test('provenance: goldens come from a clean Godot commit', () => {
  for (const g of [GOLD, CORE]) {
    assert.equal(g.format, 'w40k-data-goldens');
    assert.equal(typeof g.git_commit, 'string');
    assert.ok(!(g.git_commit as string).endsWith('-dirty'), `exported from a dirty tree: ${g.git_commit}`);
  }
});

test('parse_csv_file: Factions, Detachments, Stratagems.csv row for row', () => {
  const csv = GOLD.csv as G;
  for (const n of ['Factions', 'Detachments', 'Stratagems']) {
    const rows = parseCsvText(csvText(n));
    assertGoldenEqual(rows, csv[n], `${n}.csv`);
    assert.ok(rows.length > 0);
  }
});

test('parse_csv_file edge cases: BOM, CR, short rows, trailing delimiter, blank lines', () => {
  const rows = parseCsvText('\uFEFFa| b |c||\r\n1|2\r\n   \n\n1|2|3|4|5\n');
  assert.deepEqual(rows, [{ a: '1', b: '2' }, { a: '1', b: '2', c: '3' }]);
});

test('load_faction_codes: name_to_code / code_to_name (order included)', () => {
  const fc = GOLD.faction_codes as G;
  assertGoldenEqual(factionData.name_to_code, fc.name_to_code, 'name_to_code');
  assertGoldenEqual(factionData.code_to_name, fc.code_to_name, 'code_to_name');
  const probes = GOLD.code_probes as { [k: string]: string };
  for (const [name, code] of Object.entries(probes)) assert.equal(loader.getFactionCode(name), code, `get_faction_code(${JSON.stringify(name)})`);
});

test('load_all_faction_stratagems: every faction, every stratagem', () => {
  const all = GOLD.all_by_faction as G;
  let n = 0;
  for (const name of Object.keys(all)) {
    const got = loader.loadAllFactionStratagems(name);
    assertGoldenEqual(got, all[name], `load_all_faction_stratagems(${name})`);
    for (const d of Object.keys(got)) n += got[d].length;
  }
  assert.ok(Object.keys(all).length >= 30 && n >= 1000, `${Object.keys(all).length} factions, ${n} stratagems`);
});

/** Golden stratagem by id (ids are unique across factions; checked). */
function goldenById(): Map<string, Golden> {
  const m = new Map<string, Golden>();
  const all = GOLD.all_by_faction as G;
  for (const name of Object.keys(all)) {
    const byDet = all[name] as G;
    for (const d of Object.keys(byDet)) {
      for (const s of byDet[d] as G[]) {
        const id = s.id as string;
        if (m.has(id)) assert.equal(compareGolden(plain(s), m.get(id)!).diffs.length, 0, `duplicate id ${id} differs`);
        m.set(id, s);
      }
    }
  }
  return m;
}

test('load_faction_stratagems: per detachment (incl. "", unknown, NBSP/apostrophe variants, SM fallback) and multi-detachment arrays', () => {
  const byId = goldenById();
  const check = (key: string, got: Obj[], want: string[]): void => {
    assert.deepEqual(got.map((s) => s.id), want, key);
    for (const s of got) assertGoldenEqual(s, byId.get(s.id)!, `${key} ${s.id}`);
  };
  const byDet = GOLD.by_detachment as { [k: string]: string[] };
  for (const key of Object.keys(byDet)) {
    const i = key.indexOf('|');
    check(key, loader.loadFactionStratagems(key.slice(0, i), key.slice(i + 1)), byDet[key]);
  }
  const multi = GOLD.multi as { [k: string]: string[] };
  const all = GOLD.all_by_faction as G;
  for (const key of Object.keys(multi)) {
    const [name, kind] = key.split('|');
    // Rebuild the detachment list the exporter used (same derivation as stratagems.gd).
    const dets = detachmentsFor(name);
    const arg = kind === 'first_two' ? [dets[0], dets[1], dets[0]] : ['', ' '];
    check(key, loader.loadFactionStratagems(name, arg), multi[key]);
  }
  assert.ok(Object.keys(byDet).length > 300 && Object.keys(all).length > 0);
});

/** stratagems.gd's per-faction detachment list (row order; SM detachments appended for chapters). */
function detachmentsFor(name: string): string[] {
  const rows = parseCsvText(csvText('Stratagems'));
  const byCode = new Map<string, string[]>();
  for (const r of rows) {
    const c = stripEdges(r.faction_id ?? '');
    const d = stripEdges(r.detachment ?? '');
    if (!byCode.has(c)) byCode.set(c, []);
    if (d !== '' && !byCode.get(c)!.includes(d)) byCode.get(c)!.push(d);
  }
  const code = loader.getFactionCode(name);
  const dets = [...(byCode.get(code) ?? [])];
  if (['BT', 'BA', 'CF', 'DA', 'DW', 'IF', 'IH', 'RG', 'SAL', 'SW', 'UM', 'WS'].includes(code)) {
    for (const d of byCode.get('SM') ?? []) if (!dets.includes(d)) dets.push(d);
  }
  return dets;
}

test('core stratagem registry (StratagemManager after _ready) and dumped tables', () => {
  assertGoldenEqual(coreStratagems(coreData), CORE.core, 'core');
  assertGoldenEqual(coreData.codex_registries, CORE.codex_registries, 'codex_registries');
  assertGoldenEqual(coreData.custom_implemented_names, CORE.custom_implemented_names, 'custom names');
  assert.ok(Object.keys(coreData.core).length >= 20);
});

test('_mark_custom_implemented_stratagems: "implemented" of every faction stratagem', () => {
  const marked = CORE.implemented_marked as G;
  let n = 0;
  let flips = 0;
  for (const name of Object.keys(marked)) {
    const got: { [id: string]: boolean } = {};
    const byDet = loader.loadAllFactionStratagems(name);
    for (const d of Object.keys(byDet)) {
      for (const s of byDet[d]) {
        const before = s.implemented;
        markCustomImplemented(s, coreData);
        if (s.implemented !== before) flips++;
        got[s.id] = s.implemented;
        n++;
      }
    }
    assertGoldenEqual(got, marked[name], `implemented_marked(${name})`);
  }
  assert.ok(n >= 1000 && flips > 50, `${n} stratagems, ${flips} changed by marking`);
});

test('unit_matches_target over every distinct target dict', () => {
  const units = plain(CORE.match_units) as Obj[];
  const contexts = plain(CORE.match_contexts) as Obj[];
  const targets = plain(CORE.match_targets) as Obj[];
  const results = CORE.match_results as string[];
  let k = 0;
  let ones = 0;
  for (const u of units) {
    for (const ctx of contexts) {
      const bits = targets.map((t) => (unitMatchesTarget(u, t, ctx) ? '1' : '0')).join('');
      assert.equal(bits, results[k], `unit ${Math.floor(k / contexts.length)} context ${k % contexts.length}`);
      ones += [...bits].filter((b) => b === '1').length;
      k++;
    }
  }
  assert.ok(targets.length > 40 && ones > 0);
});

test('get_faction_stratagems_for_trigger over core + marked ORK/AC/SM', () => {
  const all: { [id: string]: Obj } = coreStratagems(coreData);
  for (const code of CORE.trigger_probe_codes as string[]) {
    const name = factionData.code_to_name[code];
    const byDet = loader.loadAllFactionStratagems(name);
    for (const d of Object.keys(byDet)) {
      for (const s of byDet[d]) {
        markCustomImplemented(s, coreData);
        all[s.id] = s;
      }
    }
  }
  const triggers: string[] = [];
  for (const id of Object.keys(all)) if (!triggers.includes(all[id].timing.trigger)) triggers.push(all[id].timing.trigger);
  triggers.push('no_such_trigger');
  const got: { [k: string]: string[] } = {};
  for (const tr of triggers) {
    for (const ph of ['command', 'movement', 'shooting', 'charge', 'fight', 'any', 'morale']) {
      for (const yt of [true, false]) {
        const ids = getFactionStratagemsForTrigger(all, 1, tr, ph, yt).map((s) => s.id);
        if (ids.length) got[`${tr}|${ph}|${yt ? 1 : 0}`] = ids;
      }
    }
  }
  assertGoldenEqual(got, CORE.trigger_probes, 'trigger_probes');
  assert.ok(Object.keys(got).length > 20);
});

test('generated stratagems-*.json are up to date (npm run build:data -- stratagems)', () => {
  for (const [name, value] of Object.entries(FRESH)) {
    const committed = readFileSync(join(GENERATED_DIR, name), 'utf8');
    assert.ok(committed === generatedText(value), `${name} is stale: run npm run build:data -w @w40k/engine -- stratagems`);
  }
  // The runtime loader over the committed file gives the same answers.
  const committed = JSON.parse(readFileSync(join(GENERATED_DIR, 'stratagems-faction.json'), 'utf8')) as FactionStratagemData;
  assert.deepEqual(new FactionStratagemLoader(committed).loadAllFactionStratagems('Orks'), loader.loadAllFactionStratagems('Orks'));
  assert.deepEqual(buildFactionData(csvText('Factions'), csvText('Stratagems')), factionData);
});
