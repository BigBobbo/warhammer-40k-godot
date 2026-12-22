// Port of 40k/tests/test_ai_combat_math_property.gd (D1), the parts that do not
// need the engine's attack resolution:
//   - the corpus: every distinct weapon profile in 40k/armies/*.json, deduped on
//     the whole profile, in _collect_weapons order, with _profile_signature (the
//     catalogue key) and its "no two profiles share a signature" guard;
//   - the duels (_defender_grid, _make_unit, 4" ranged / 1" melee) and the AI
//     prediction exactly as the test computes it (efficiency divided back out
//     for ranged; _estimate_melee_damage for melee) — equal to Godot's;
//   - the catalogue lint (_lint_catalogue) and the judgement (_judge /
//     _ratchet_holds) applied to every catalogued pair with the TS prediction
//     against the engine mean recorded in the catalogue.
// NOT ported yet: rolling the duels through the engine (RulesEngine.resolve_shoot /
// resolve_melee_attacks Monte-Carlo) — the JS attack pipelines (Phase 2 items
// 2.4-2.6) do not exist yet. Until they do, the AI side is pinned to Godot's AI
// exactly (here and in damage-goldens.test.ts), and Godot's property test pins
// Godot's AI to Godot's engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidInt } from '@w40k/engine/compat';
import { woundThreshold } from '@w40k/engine/attack';
import { readGolden } from './support/golden.ts';
import * as D from '../src/eval/damage.ts';
import { createAiMemory } from '../src/memory.ts';
import type { AbilityEffectsTable } from '../src/eval/abilities.ts';

type U = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, '..', '..', '..', '..');
const FX: AbilityEffectsTable = JSON.parse(readFileSync(join(REPO, 'web', 'packages', 'engine', 'src', 'data', 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS;
const G = readGolden('godot-ai-damage.json.gz').property;

const TOLERANCE = 0.10;
const FAST_TIER = 50;
const DEFENDER_WOUNDS = 120;
const DRIFT_ALLOWANCE = 0.15;
const TOLERANCE_LIST: Record<string, { rel: number }> = { torrent: { rel: 0.20 } };
const CATALOGUE_CAUSES = ['twin-linked', 'anti-union', 'anti+devastating-wounds', 'dice-valued-strength'];
const ATTACKER = { x: 1000.0, y: 1000.0 };

function sortedJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(sortedJson).join(',') + ']';
  if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + sortedJson((v as U)[k])).join(',') + '}';
  return JSON.stringify(v);
}

const sigValue = (v: unknown) => { const t = String(v); return isValidInt(t) ? t : `(${t})`; };
function profileSignature(w: U): string {
  const melee = String(w.type ?? '').toLowerCase() === 'melee';
  const skill = String(w[melee ? 'weapon_skill' : 'ballistic_skill'] ?? '');
  const skillTxt = isValidInt(skill) ? `${melee ? 'WS' : 'BS'}${skill}+` : `${melee ? 'WS' : 'BS'}${skill}`;
  const rng = melee ? 'Melee' : `${String(w.range ?? '?')}"`;
  const rules = String(w.special_rules ?? '').trim().toLowerCase();
  let sig = `${rng} A${sigValue(w.attacks ?? '')} ${skillTxt} S${sigValue(w.strength ?? '')} AP${String(w.ap ?? '')} D${sigValue(w.damage ?? '')}`;
  if (rules !== '' && rules !== '<null>') sig += '; ' + rules;
  return `${String(w.name ?? '?')} [${sig}]`;
}

/** _collect_weapons over 40k/armies (sorted file names, raw JSON, whole-profile dedupe). */
function collectWeapons(): { weapon: U; sig: string; source: string }[] {
  const dir = join(REPO, '40k', 'armies');
  const seen = new Set<string>();
  const sigs = new Map<string, string>();
  const out: { weapon: U; sig: string; source: string }[] = [];
  for (const fname of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const parsed = JSON.parse(readFileSync(join(dir, fname), 'utf8'));
    for (const u of Object.values(parsed.units ?? {}) as U[]) {
      for (const w of u?.meta?.weapons ?? []) {
        if (w === null || typeof w !== 'object' || Array.isArray(w)) continue;
        const key = sortedJson(w);
        if (seen.has(key)) continue;
        seen.add(key);
        const sig = profileSignature(w);
        assert.ok(!sigs.has(sig), `two distinct profiles share the catalogue signature '${sig}' (${sigs.get(sig)} and ${fname})`);
        sigs.set(sig, fname);
        out.push({ weapon: w, sig, source: fname });
      }
    }
  }
  return out;
}

function makeUnit(uid: string, owner: number, d: U, weapons: U[], at: { x: number; y: number }): U {
  const n = d.models ?? 1;
  const models = Array.from({ length: n }, (_, i) => ({ id: `m${i}`, alive: true, wounds: d.w ?? 1, current_wounds: d.w ?? 1, base_mm: 32, position: { x: at.x + i * 40.0, y: at.y } }));
  const stats: U = { move: 6, toughness: d.t ?? 4, save: d.sv ?? 4, wounds: d.w ?? 1, leadership: 6, objective_control: 1 };
  if ((d.inv ?? 0) > 0) stats.invuln = d.inv;
  return { id: uid, squad_id: uid, owner, status: 'DEPLOYED', meta: { name: uid, keywords: d.kw ?? ['INFANTRY'], stats, points: 100, weapons, abilities: [] }, models, flags: {} };
}

function predict(weapon: U, d: U): number {
  const ctx = { mem: createAiMemory(), abilityEffects: FX };
  const melee = String(weapon.type ?? '').toLowerCase() === 'melee';
  const sep = melee ? 1.0 : 4.0;
  const target = makeUnit('U_DEF', 2, d, [], { x: ATTACKER.x + sep * 40.0, y: ATTACKER.y });
  const shooter = makeUnit('U_ATT', 1, { t: 4, sv: 3, w: 3, models: 1 }, [weapon], ATTACKER);
  const snapshot = { units: { U_ATT: shooter, U_DEF: target }, meta: { battle_round: 1 }, board: { terrain_features: [] } };
  if (melee) return D.estimateMeleeDamage(ctx, shooter, target, snapshot);
  let p = D.estimateWeaponDamage(ctx, weapon, target, snapshot, shooter);
  const eff = D.calculateEfficiencyMultiplier(ctx, weapon, target);
  if (eff > 0.0) p /= eff;
  return p;
}

function ratchetHolds(ratio: number, recorded: number): boolean {
  if (!(ratio > 0) || !(recorded > 0) || !Number.isFinite(ratio) || !Number.isFinite(recorded)) return false;
  const lr = Math.log(ratio), lrec = Math.log(recorded);
  if (Math.sign(lr) !== Math.sign(lrec)) return false;
  return Math.abs(lr) <= Math.abs(lrec) + Math.log(1.0 + DRIFT_ALLOWANCE);
}

function judge(predicted: number, actual: number, se: number, bar: number, known: U | null) {
  const rel = Math.abs(predicted - actual) / Math.max(actual, 0.05);
  const agree = rel <= bar || Math.abs(predicted - actual) <= 3.0 * se;
  const ratio = actual > 0 ? predicted / actual : Infinity;
  if (agree || known === null) return { rel, ratio, agree, known: false, green: agree };
  const held = ratchetHolds(ratio, Number(known.ratio ?? 1.0));
  return { rel, ratio, agree, known: held, green: held };
}

const corpus = collectWeapons();

test('corpus = Godot _collect_weapons (order, signatures, sources), at least the fast tier', () => {
  assert.equal(G.fast_tier, FAST_TIER);
  assert.equal(G.tolerance, TOLERANCE);
  assert.ok(corpus.length >= FAST_TIER, `${corpus.length} profiles`);
  assert.deepEqual(corpus.map((c) => [c.sig, c.source]), G.rows.map((r: U) => [r.sig, r.source]));
  assert.deepEqual(corpus.map((c) => c.weapon), G.rows.map((r: U) => r.weapon));
});

test('duel predictions (every profile x defender grid, full tier) equal Godot\'s AI exactly', () => {
  assert.equal(G.defenders.length, 5);
  assert.ok(G.defenders.every((d: U) => d.w === DEFENDER_WOUNDS && d.models === 1));
  let n = 0;
  corpus.forEach((c, i) => {
    G.defenders.forEach((d: U, j: number) => {
      const p = predict(c.weapon, d);
      assert.equal(p, G.rows[i].predicted[j], `${c.sig} vs ${d.label}`);
      n++;
    });
  });
  assert.equal(n, corpus.length * 5);
});

test('catalogue lint (_lint_catalogue) and every catalogued pair still holds its ratchet with the TS prediction', () => {
  const cat = JSON.parse(readFileSync(join(REPO, '40k', 'tests', 'ai_combat_math_known_divergences.json'), 'utf8'));
  assert.equal(cat.edition, 11, 'catalogue edition');
  assert.equal(cat.defender_wounds, DEFENDER_WOUNDS);
  assert.ok(cat.tier === 'fast' || cat.tier === 'full');
  assert.ok(Number(cat.samples) > 0);
  assert.equal(String(cat.only ?? ''), '');
  const bySig = new Map(corpus.map((c) => [c.sig, c.weapon]));
  const byLabel = new Map<string, U>(G.defenders.map((d: U) => [d.label, d]));
  const entries = Object.entries(cat.divergences) as [string, U][];
  assert.ok(entries.length > 0);
  for (const [key, e] of entries) {
    const cut = key.lastIndexOf('|');
    const ksig = key.slice(0, cut), klabel = key.slice(cut + 1);
    assert.ok(CATALOGUE_CAUSES.includes(e.cause), `${key}: cause ${e.cause}`);
    const why = String(e.why ?? '').trim();
    assert.ok(why !== '' && !why.startsWith('UNDIAGNOSED'), `${key}: undiagnosed`);
    assert.equal(e.kind, ksig.includes('[Melee ') ? 'melee' : 'ranged', `${key}: kind`);
    assert.ok(e.ratio > 0 && Number.isFinite(e.ratio) && Math.abs(e.ratio - 1.0) >= 1e-6, `${key}: ratio`);
    const mt = /^T(\d+) /.exec(klabel), ms = / S(\d+) AP/.exec(ksig);
    for (const m of why.matchAll(/S(\d+) vs T(\d+) (?:wounds on|needs) (\d)\+/g)) {
      const [s, t, n] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (mt) assert.equal(t, Number(mt[1]), `${key}: why quotes T${t}`);
      if (ms) assert.equal(s, Number(ms[1]), `${key}: why quotes S${s}`);
      assert.equal(woundThreshold(s, t), n, `${key}: S${s} vs T${t} needs ${n}+`);
    }
    // the profile and defender still exist, and the TS prediction matches what was catalogued
    const w = bySig.get(ksig), d = byLabel.get(klabel);
    assert.ok(w && d, `${key}: profile or defender no longer exists`);
    const p = predict(w, d);
    assert.ok(Math.abs(p - e.predicted) <= 0.0005 + 1e-12, `${key}: TS predicts ${p}, catalogued ${e.predicted}`);
    const tol = Object.entries(TOLERANCE_LIST).find(([k]) => `${w.name} ${w.special_rules ?? ''}`.toLowerCase().includes(k));
    const j = judge(p, e.resolved, e.se, tol ? tol[1].rel : TOLERANCE, e);
    assert.ok(!j.agree && j.known && j.green, `${key}: catalogued pair should be a held ratchet (ratio ${j.ratio}, recorded ${e.ratio})`);
  }
});
