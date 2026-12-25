// AI foundations vs Godot: params.defaults (generated), the get_param resolver
// and rule DSL, the AI RNG stream, and the memory reset sets.
// Oracle: 40k/tools/parity/export_ai_params_goldens.gd -> fixtures/godot-ai-params.json.gz
import test from 'node:test';
import assert from 'node:assert/strict';
import { readGolden, sameNumber } from './support/golden.ts';
import { AI_CONSTS, AI_PARAMS } from '../src/params.defaults.ts';
import {
  createAiMemory, resetCaches, resetArmyArchetypeCache, clearAllProfiles, resetRuntimeState,
  type AiMemory,
} from '../src/memory.ts';
import { GODOT_AIPLAYER_FIELDS, GODOT_STATICS } from '../src/memory-map.ts';
import {
  evaluateRules, getBaseParamValue, getParam, getParamInt, loadConfigOverrides, loadPlayerProfile, takeParamReads,
} from '../src/params.ts';
import { takeThinkingSteps } from '../src/records.ts';
import { aiRandf, aiRandi, aiShuffle, isAiSeeded, setAiSeed, suggestBoardSeed } from '../src/rng.ts';
import { configLayers, aiDataFrom } from '../src/data.ts';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const G = readGolden('godot-ai-params.json.gz');
const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');

test('golden header: 11e, clean tree', () => {
  assert.equal(G.edition, 11);
  assert.ok(!String(G.git_commit).endsWith('-dirty'), `golden exported from a dirty tree: ${G.git_commit}`);
});

test('AI_CONSTS equals AIDecisionMaker.get_script_constant_map() (every numeric/array const)', () => {
  const godot = G.consts.values as Record<string, unknown>;
  assert.deepEqual(Object.keys(AI_CONSTS).sort(), Object.keys(godot).sort());
  for (const [name, c] of Object.entries(AI_CONSTS)) {
    const gv = godot[name];
    if (c.kind === 'array') assert.deepEqual(c.value, gv, name);
    else assert.ok(sameNumber(c.value as number, gv as number), `${name}: TS ${c.value} vs Godot ${gv}`);
  }
});

test('AI_PARAMS names = Godot param_names (same order: first call site)', () => {
  assert.deepEqual(Object.keys(AI_PARAMS), G.param_names);
});

test('AI_PARAMS defaults resolve to the const they name', () => {
  for (const [name, p] of Object.entries(AI_PARAMS)) {
    if (p.const === null) continue;
    const c = (AI_CONSTS as Record<string, { value: unknown }>)[p.const];
    assert.ok(c, `${name}: const ${p.const} missing`);
    const v = p.kind === 'int' ? Math.trunc(c.value as number) : c.value;
    assert.equal(p.default, v, name);
  }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- scenario JSON from the golden
function runScenario(sc: any): { mem: AiMemory; results: number[]; steps: string[]; reads: Map<string, number>; overrides: Map<string, number>; base: Record<string, number> } {
  const mem = createAiMemory();
  clearAllProfiles(mem);
  resetCaches(mem);
  mem.config.configOverrides = new Map(Object.entries(structuredClone(sc.config)));
  for (const [player, profile] of sc.profiles) loadPlayerProfile(mem, player, structuredClone(profile));
  mem.caches.currentPlayer = sc.current_player;
  if (sc.rules_player > 0) evaluateRules(mem, sc.rules_player, sc.context);
  const steps = takeThinkingSteps(mem);
  const overrides = new Map(mem.caches.activeRuleOverrides);
  takeParamReads(mem);
  const results = sc.queries.map(([fn, name, dflt]: [string, string, number]) =>
    fn === 'i' ? getParamInt(mem, name, Math.trunc(dflt)) : getParam(mem, name, dflt));
  const reads = takeParamReads(mem);
  const base: Record<string, number> = {};
  for (const [, name] of sc.queries) base[name] = getBaseParamValue(mem, name);
  return { mem, results, steps, reads, overrides, base };
}

test('resolver + rule DSL: every Godot scenario', () => {
  assert.ok(G.resolver.length >= 10);
  for (const g of G.resolver) {
    const sc = g.input;
    const r = runScenario(sc);
    assert.deepEqual(r.results, g.results, `${sc.name}: results`);
    assert.deepEqual([...r.overrides], Object.entries(g.rule_overrides), `${sc.name}: rule overrides`);
    assert.deepEqual(r.steps, g.thinking_steps, `${sc.name}: thinking steps`);
    assert.deepEqual([...r.reads], Object.entries(g.param_reads), `${sc.name}: param reads (order)`);
    assert.deepEqual(r.base, g.base_values, `${sc.name}: _get_base_param_value`);
  }
});

test('shipped config layers = Godot load_config_overrides()', () => {
  assert.equal(G.config_files.user_config_exists, false, 'the export machine had a user://ai_config.json');
  const data = aiDataFrom(JSON.parse(readFileSync(join(PKG, 'src', 'data', 'generated', 'ai-data.json'), 'utf8')));
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  assert.deepEqual([...mem.config.configOverrides], Object.entries(G.config_files.overrides));
  assert.equal(mem.config.configLoaded, G.config_files.loaded);
});

test('AI RNG: set_ai_seed / ai_randf / ai_randi / ai_shuffle streams', () => {
  for (const s of G.rng.sequences) {
    const mem = createAiMemory();
    setAiSeed(mem, BigInt(s.seed));
    assert.equal(isAiSeeded(mem), s.seeded);
    const randf = Array.from({ length: 8 }, () => aiRandf(mem));
    const randi = Array.from({ length: 4 }, () => aiRandi(mem));
    const shuffles = [0, 1, 2, 5, 10, 17].map((n) => {
      const arr = Array.from({ length: n }, (_, i) => i);
      aiShuffle(mem, arr);
      return arr;
    });
    const after = Array.from({ length: 3 }, () => aiRandf(mem));
    assert.deepEqual(randf, s.randf, `seed ${s.seed} randf`);
    assert.deepEqual(randi, s.randi, `seed ${s.seed} randi`);
    assert.deepEqual(shuffles, s.shuffles, `seed ${s.seed} shuffle`);
    assert.deepEqual(after, s.randf_after, `seed ${s.seed} randf after`);
  }
  for (const b of G.rng.board_seeds) assert.equal(suggestBoardSeed(b.phase, b.player, b.units_json), b.seed);
  const mem = createAiMemory();
  assert.throws(() => aiRandf(mem), /entropy/);
  setAiSeed(mem, -1, () => 5n);
  assert.equal(isAiSeeded(mem), G.rng.unseeded_after_minus_one);
});

// ------------------------------------------------------------- reset sets

function sentinelFor(v: unknown): unknown {
  if (v instanceof Map) return new Map([['__sentinel', true]]);
  if (Array.isArray(v)) return ['__sentinel'];
  if (typeof v === 'boolean') return !v;
  if (typeof v === 'number' || v === undefined) return 424242;
  if (typeof v === 'string') return '__sentinel';
  if (v === null) return { x: 4242, y: 4243 };
  if (typeof v === 'object') return { __sentinel: true };
  throw new Error(`no sentinel for ${typeof v}`);
}
function resolvePath(mem: AiMemory, path: string): { get(): unknown; set(v: unknown): void } {
  const [head, key] = path.split(':');
  const [group, field] = head.split('.');
  const obj = (mem as unknown as Record<string, Record<string, unknown>>)[group];
  if (key !== undefined) {
    const map = () => obj[field] as Map<string, unknown>;
    return { get: () => map().get(key), set: (v) => map().set(key, v) };
  }
  return { get: () => obj[field], set: (v) => { obj[field] = v; } };
}

function probe(table: Readonly<Record<string, string>>, after: Record<string, string>, reset: (m: AiMemory) => void): void {
  const mem = createAiMemory();
  const paths = Object.entries(table).filter(([, p]) => !p.startsWith('-') && !p.startsWith('rng.gen'));
  const sentinels = new Map<string, unknown>();
  for (const [, p] of paths) {
    const r = resolvePath(mem, p);
    const s = sentinelFor(r.get());
    sentinels.set(p, structuredClone(s));
    r.set(s);
  }
  reset(mem);
  for (const [name, p] of paths) {
    const godot = after[name];
    if (godot === undefined || godot.startsWith('untested')) continue;
    let same: boolean;
    try { assert.deepEqual(resolvePath(mem, p).get(), sentinels.get(p)); same = true; } catch { same = false; }
    const ts = same ? 'kept' : 'reset';
    assert.equal(ts, godot, `${name} (${p})`);
  }
}

test('every AIDecisionMaker static var is mapped into AiMemory', () => {
  assert.deepEqual(Object.keys(GODOT_STATICS), G.statics.names);
  const mem = createAiMemory();
  for (const p of Object.values(GODOT_STATICS)) {
    if (p.startsWith('-')) continue;
    const [head, key] = p.split(':');
    const [group, field] = head.split('.');
    const obj = (mem as unknown as Record<string, Record<string, unknown>>)[group];
    assert.ok(Object.hasOwn(obj, field), `${p} is not a field of AiMemory`);
    if (key !== undefined) assert.ok(obj[field] instanceof Map, `${p}: not a Map`);
  }
});

test('resetCaches / resetArmyArchetypeCache / clearAllProfiles reset exactly what Godot resets', () => {
  probe(GODOT_STATICS, G.statics.reset_caches.after, (m) => resetCaches(m));
  probe(GODOT_STATICS, G.statics.reset_army_archetype_cache.after, (m) => resetArmyArchetypeCache(m));
  probe(GODOT_STATICS, G.statics.clear_all_profiles.after, (m) => clearAllProfiles(m));
});

test('every AIPlayer var is mapped; resetRuntimeState (= resetOnLoad) resets what reset_runtime_state resets', () => {
  assert.deepEqual(Object.keys(GODOT_AIPLAYER_FIELDS), G.ai_player.names);
  probe(GODOT_AIPLAYER_FIELDS, G.ai_player.reset_runtime_state.after, (m) => resetRuntimeState(m));
  // reset_runtime_state calls AIDecisionMaker.reset_caches too
  probe(GODOT_STATICS, G.statics.reset_caches.after, (m) => resetRuntimeState(m));
});
